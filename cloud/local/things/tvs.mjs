// TVs and TV time: for the walk through the contract (test/access.test.mjs), and for `make dev`.
import { house } from "../house.mjs";

/** An hour of TV for this child. The time has the ID of the reward that was asked for. */
export async function anHour(adult, childId) {
  const { id: rewardId } = await adult.made("/rewards", { title: "A long movie", cost: 6, kind: "screen_time", minutes: 60, target: "tv" });
  await adult.made(`/children/${childId}/points`, { points: 6, reason: "For a movie" });
  return (await adult.made(`/children/${childId}/redemptions`, { rewardId })).id;
}

/** One TV asks who is watching, and a parent has opened the other. */
export async function make({ home, adult, childId }) {
  const tv = await adult.made("/tvs", { name: "Den TV", room: "Den" }); // the first one, so its key is `tv-1`
  const open = await adult.made("/tvs", { name: "Playroom TV" });
  const [creditId, { online }] = await Promise.all([
    anHour(adult, childId),
    house(home),
    adult.post(`/tvs/${tv.id}/ask`),
    adult.post("/tvs/open", { tvIds: [open.id], duration: "1h" }),
  ]);
  await online(); // a child's time starts only while the house asks
  const { tvs } = (await adult.get("/inbox")).body;
  // An iPad's banked time is named the same in its path, so this one is only for its own operation.
  return { tvId: tv.id, forfeitTvCredit: { creditId }, promptId: tvs.tvs[0].prompt.id };
}

/** The names of what belongs to no child. */
export const common = ["tvId", "promptId"];

export const bodies = {
  closeTvs: ({ tvId }) => ({ tvIds: [tvId] }),
  startTvSession: ({ childId }, body) => ({ ...body, childId }),
  watchTv: ({ tvId }) => ({ tvId }),
  // These need the TVs that `make` makes.
  extendTvs: (_, body) => body,
  openTvs: (_, body) => body,
  reportTvPower: (_, body) => body,
};

/** Time that was bought goes back with its reward. */
export const refused = { forfeitTvCredit: 409 };

/** What `make dev` shows in each of its families. The house stays on the line, so a child's time can start. */
export async function dev({ home, adult }) {
  const [den] = await Promise.all([adult.made("/tvs", { name: "Den TV", room: "Den" }), adult.made("/tvs", { name: "Playroom TV" }), anHour(adult, home.children[0])]);
  const says = (news) => console.log(`${home.name}, the house itself: ${news}`);
  const { stay, power } = await house(home, { tell: says });
  await power(den.key, "playing");
  await stay((tvs) => says(tvs.length ? `online now: ${tvs.join(", ")}` : "all TVs are off"));
}
