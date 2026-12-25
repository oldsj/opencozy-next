// The week's meals: which week it is, and that nobody's plan or recipe is overwritten or lost.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { start } from "../local/world.mjs";

const world = await start();
after(() => world.close());
const said = (answer) => [answer.status, answer.body?.error?.code];

test("the plan is the family's own week, and no parent overwrites another's unseen", async () => {
  const family = (name, zone) => world.family({ name, zone, adults: [["Olive", `${name.slice(0, 5)}@example.test`]], children: ["Robin"] });
  const home = await family("Maple House", "Pacific/Auckland");
  const adult = await home.as("adult");
  const wall = await home.as("display", { scopes: ["today", "meals"] });
  const soup = { title: "Soup", servings: 4, ingredients: ["1 onion"], steps: ["Simmer."] };
  const { id: recipeId } = await adult.made("/recipes", soup);

  const days = async (week = "") => (await wall.get(`/meals${week}`)).body.days;
  assert.ok((await days()).some(({ date }) => date === home.today()));
  for (const date of ["2027-01-04", "2027-01-10"]) {
    assert.deepEqual((await days(`?week=${date}`)).map((day) => day.date), [4, 5, 6, 7, 8, 9, 10].map((n) => `2027-01-${String(n).padStart(2, "0")}`));
  }

  const plan = (meal, slot = "dinner") => adult.send("PUT", `/meals/2027-01-10/${slot}`, meal);
  assert.equal((await plan({ recipeId, expectedVersion: 0 })).body.title, "Soup");
  assert.equal((await plan({ title: "Toast", expectedVersion: 0 }, "breakfast")).status, 200);
  assert.deepEqual(said(await plan({ title: "Pizza", expectedVersion: 0 })), [409, "version_conflict"]);
  assert.deepEqual(said(await plan({ title: "Pizza", recipeId, expectedVersion: 1 })), [422, "recipe_or_title"]);
  assert.deepEqual(said(await adult.send("PUT", "/meals/0226-01-10/dinner", { title: "Pizza", expectedVersion: 0 })), [400, "bad_date"]);
  const other = await (await family("Harbor House")).as("adult");
  assert.deepEqual(said(await other.send("PUT", "/meals/2027-01-10/dinner", { recipeId, expectedVersion: 0 })), [404, "no_such_recipe"]);

  // An archived recipe stays where it was planned, under its new name.
  const edit = { ...soup, title: "Onion soup", archived: true, expectedVersion: 1 };
  assert.equal((await adult.send("PUT", `/recipes/${recipeId}`, edit)).status, 200);
  assert.deepEqual(said(await adult.send("PUT", `/recipes/${recipeId}`, edit)), [409, "version_conflict"]);
  assert.deepEqual((await wall.get("/recipes")).body.recipes, []);
  assert.deepEqual((await days("?week=2027-01-10"))[6].meals.map(({ slot, title }) => [slot, title]), [["breakfast", "Toast"], ["dinner", "Onion soup"]]);

  assert.deepEqual(said(await adult.send("DELETE", "/meals/2027-01-10/dinner?expectedVersion=2")), [409, "version_conflict"]);
  assert.equal((await adult.send("DELETE", "/meals/2027-01-10/dinner?expectedVersion=1")).status, 204);
  assert.equal((await days("?week=2027-01-10"))[6].meals.length, 1);
});
