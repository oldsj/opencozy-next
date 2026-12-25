// Meals and recipes, for the walk through the contract (test/access.test.mjs) and for `make dev`.
const soup = { title: "Lentil soup", servings: 4, ingredients: ["1 cup red lentils", "1 onion", "2 carrots"], steps: ["Soften the onion and the carrots.", "Add the lentils and four cups of water.", "Simmer for 20 minutes."] };
const pancakes = { title: "Pancakes", servings: 4, ingredients: ["2 cups flour", "2 eggs", "1½ cups milk"], steps: ["Whisk everything.", "Fry until golden."] };
const tacos = { title: "Bean tacos", servings: 4, ingredients: ["8 tortillas", "2 cans black beans", "1 avocado"], steps: ["Warm the beans.", "Fill the tortillas."] };

export async function make({ adult, home }) {
  const { id: recipeId } = await adult.made("/recipes", soup);
  await adult.send("PUT", `/meals/${home.today()}/dinner`, { recipeId, expectedVersion: 0 });
  return { recipeId, date: home.today(), slot: "dinner" };
}

export const bodies = {
  setMeal: (_, body) => ({ ...body, expectedVersion: 1 }),
  updateRecipe: (_, body) => ({ ...body, expectedVersion: 1 }),
};

/** It names something that belongs to no child, so whoever may act for only one of them gets it too. */
export const forEveryChild = ["getRecipe"];

/** A week of meals for one of the families. */
export async function dev({ home, adult }) {
  if (home.name !== "Maple House") return;
  const recipes = [];
  for (const recipe of [soup, pancakes, tacos]) recipes.push((await adult.made("/recipes", recipe)).id);
  const [soupId, pancakesId, tacosId] = recipes;
  const { days } = (await adult.get("/meals")).body;
  const dinners = [{ recipeId: soupId }, { title: "Pasta with peas" }, { recipeId: tacosId }, { title: "Leftovers", note: "Finish the soup." }, { title: "Pizza night" }, { title: "Baked potatoes" }, { title: "Roast vegetables" }];
  const plan = (date, slot, meal) => adult.send("PUT", `/meals/${date}/${slot}`, { ...meal, expectedVersion: 0 });
  for (const [n, { date }] of days.entries()) {
    await plan(date, "breakfast", n < 5 ? { title: "Oatmeal" } : { recipeId: pancakesId });
    await plan(date, "lunch", { title: n < 5 ? "Lunch box" : "Sandwiches" });
    await plan(date, "dinner", dinners[n]);
  }
}
