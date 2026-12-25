// A family that came from another app, for the walk through the contract (test/access.test.mjs) and for `make dev`.
// Only the import writes this otherwise (test/import.test.mjs).
export async function make({ home, childId }) {
  await home.rows(`INSERT INTO brought (child, points, ipad, tv) VALUES ('${childId}', 5, 90, 60)`);
  return {};
}

export const dev = ({ home }) => make({ home, childId: home.children[0] });
