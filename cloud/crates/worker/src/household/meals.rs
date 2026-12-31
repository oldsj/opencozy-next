//! The week's meals, and the recipes they can come from.
use super::{
    credentials::Caller,
    live::Topic,
    work::{Change, Look},
};
use crate::{
    answer::{Answer, created, nothing, ok},
    fault::{Fault, must, not_found, refuse, stale},
};
use api::{
    requests::{MealsChange, MealsRead},
    types::{Meal, MealDay, MealSlot, MealWeek, Recipe, RecipeEdit, RecipeList, SetMeal},
};
use jiff::civil::Date;
use rules::day::add_days;
use serde_json::json;
use uuid::Uuid;

/// Archived ones don't count.
const MOST_RECIPES: i64 = 1000;

pub const STEPS: &[&str] = &["
    CREATE TABLE recipe (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        servings INTEGER NOT NULL,
        ingredients TEXT NOT NULL, -- a JSON list
        steps TEXT NOT NULL, -- a JSON list
        archived INTEGER NOT NULL DEFAULT 0, -- 1 if it is. Nothing is deleted, for the meals that were planned
        version INTEGER NOT NULL DEFAULT 1
    ) STRICT;
    CREATE TABLE meal (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        slot TEXT NOT NULL,
        recipe TEXT REFERENCES recipe (id), -- then its title counts
        title TEXT,
        note TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        UNIQUE (date, slot),
        CHECK ((recipe IS NULL) <> (title IS NULL))
    ) STRICT;
"];

pub fn read(look: &Look, _: &Caller, wanted: MealsRead) -> Result<Answer, Fault> {
    match wanted {
        MealsRead::GetMealWeek { query } => {
            let date = query.week.unwrap_or_else(|| look.now.today());
            plannable(date)?;
            let monday = add_days(date, -i64::from(date.weekday().to_monday_zero_offset()));
            let days = (0..7).map(|n| {
                let date = add_days(monday, n);
                let meals = meals(look, date)?;
                Ok(MealDay { date, meals })
            });
            ok(&MealWeek {
                week_start: monday,
                days: days.collect::<Result<_, Fault>>()?,
            })
        }
        MealsRead::ListRecipes { query } => ok(&RecipeList {
            recipes: look.rows(
                "SELECT json_object('id', id, 'title', title, 'servings', servings,
                    'archived', json(iif(archived, 'true', 'false'))) AS json
                 FROM recipe WHERE NOT archived OR ?1->>'archived'
                 ORDER BY title COLLATE NOCASE, rowid",
                json!({"archived": query.archived.unwrap_or(false)}),
            )?,
        }),
        MealsRead::GetRecipe { recipe_id } => ok(&recipe(look, recipe_id)?),
    }
}

pub fn change(change: &Change, _: &Caller, wanted: MealsChange) -> Result<Answer, Fault> {
    let answer = match wanted {
        MealsChange::SetMeal { date, slot, body } => plan(change, date, slot, &body),
        MealsChange::ClearMeal { date, slot, query } => {
            let meal = meal(change, date, slot)?.ok_or_else(not_found)?;
            if meal.version != query.expected_version {
                return Err(stale("meal"));
            }
            change.run(
                "DELETE FROM meal WHERE id = ?1->>'id'",
                json!({"id": meal.id}),
            )?;
            nothing()
        }
        MealsChange::CreateRecipe { body } => {
            room(change)?;
            let id = change.new_id()?;
            change.run(
                "INSERT INTO recipe (id, title, servings, ingredients, steps) VALUES
                    (?1->>'id', ?1->>'title', ?1->>'servings', ?1->>'ingredients', ?1->>'steps')",
                json!({
                    "id": id, "title": body.title.trim(), "servings": body.servings,
                    "ingredients": trimmed(&body.ingredients), "steps": trimmed(&body.steps),
                }),
            )?;
            created(&recipe(change, id)?)
        }
        MealsChange::UpdateRecipe { recipe_id, body } => edit(change, recipe_id, &body),
    };
    change.tell(Topic::Meals, None);
    answer
}

fn plan(change: &Change, date: Date, slot: MealSlot, new: &SetMeal) -> Result<Answer, Fault> {
    plannable(date)?;
    if new.recipe_id.is_some() == new.title.is_some() {
        let words = "Choose a recipe or type what's planned, not both.";
        return refuse(422, "recipe_or_title", words);
    }
    if let Some(id) = new.recipe_id
        && !recipe_exists(change, id)?
    {
        return refuse(
            404,
            "no_such_recipe",
            "That recipe isn't in this household.",
        );
    }
    let before = meal(change, date, slot)?;
    if before.as_ref().map_or(0, |meal| meal.version) != new.expected_version {
        return Err(stale("meal"));
    }
    let id = before.map_or_else(|| change.new_id(), |meal| Ok(meal.id))?;
    change.run(
        "INSERT INTO meal (id, date, slot, recipe, title, note) VALUES (?1->>'id', ?1->>'date',
            ?1->>'slot', ?1->>'recipe', ?1->>'title', ?1->>'note')
         ON CONFLICT (id) DO UPDATE SET recipe = excluded.recipe, title = excluded.title,
            note = excluded.note, version = version + 1",
        json!({
            "id": id, "date": date, "slot": slot, "recipe": new.recipe_id,
            "title": new.title.as_deref().map(str::trim), "note": new.note.as_deref().map(str::trim),
        }),
    )?;
    ok(&must(meal(change, date, slot)?)?)
}

fn edit(change: &Change, id: Uuid, new: &RecipeEdit) -> Result<Answer, Fault> {
    let before = recipe(change, id)?;
    if before.version != new.expected_version {
        return Err(stale("recipe"));
    }
    if before.archived && !new.archived {
        room(change)?;
    }
    change.run(
        "UPDATE recipe SET title = ?1->>'title', servings = ?1->>'servings',
            ingredients = ?1->>'ingredients', steps = ?1->>'steps', archived = ?1->>'archived',
            version = version + 1
         WHERE id = ?1->>'id'",
        json!({
            "id": id, "title": new.title.trim(), "servings": new.servings,
            "ingredients": trimmed(&new.ingredients), "steps": trimmed(&new.steps),
            "archived": new.archived,
        }),
    )?;
    ok(&recipe(change, id)?)
}

fn trimmed(lines: &[String]) -> Vec<&str> {
    lines.iter().map(|line| line.trim()).collect()
}

/// Against slips of the finger, such as the year 0226.
fn plannable(date: Date) -> Result<(), Fault> {
    if !(2000..=2199).contains(&date.year()) {
        return refuse(400, "bad_date", "Choose a date between 2000 and 2199.");
    }
    Ok(())
}

fn room(look: &Look) -> Result<(), Fault> {
    let count: Option<i64> = look.one(
        "SELECT json(count(*)) AS json FROM recipe WHERE NOT archived",
        json!({}),
    )?;
    if must(count)? >= MOST_RECIPES {
        let words =
            format!("A household can have at most {MOST_RECIPES} recipes. Archive some first.");
        return refuse(422, "too_many_recipes", words);
    }
    Ok(())
}

fn recipe_exists(look: &Look, id: Uuid) -> Result<bool, Fault> {
    let found: Option<Uuid> = look.one(
        "SELECT json_quote(id) AS json FROM recipe WHERE id = ?1->>'id'",
        json!({"id": id}),
    )?;
    Ok(found.is_some())
}

fn recipe(look: &Look, id: Uuid) -> Result<Recipe, Fault> {
    let recipe = look.one(
        "SELECT json_object('id', id, 'title', title, 'servings', servings,
            'archived', json(iif(archived, 'true', 'false')), 'ingredients', json(ingredients),
            'steps', json(steps), 'version', version) AS json
         FROM recipe WHERE id = ?1->>'id'",
        json!({"id": id}),
    )?;
    recipe.ok_or_else(not_found)
}

fn meal(look: &Look, date: Date, slot: MealSlot) -> Result<Option<Meal>, Fault> {
    let meals = meals(look, date)?;
    Ok(meals.into_iter().find(|meal| meal.slot == slot))
}

/// A day's, from breakfast to dinner.
pub fn meals(look: &Look, date: Date) -> Result<Vec<Meal>, Fault> {
    look.rows(
        // `json_patch` leaves out what is null.
        "SELECT json_patch('{}', json_object('id', meal.id, 'slot', slot,
            'title', coalesce(recipe.title, meal.title), 'recipeId', recipe, 'note', note,
            'version', meal.version)) AS json
         FROM meal LEFT JOIN recipe ON recipe.id = meal.recipe WHERE date = ?1->>'date'
         ORDER BY CASE slot WHEN 'breakfast' THEN 1 WHEN 'lunch' THEN 2 ELSE 3 END",
        json!({"date": date}),
    )
}
