// Hands the operator's questions to the app's objects, which no request from outside can reach otherwise.
// It answers only to the key that `ask.mjs` made for this one time, and only until its time is up. It logs nothing.

const objectOf = (namespace, name, call) => namespace.getByName(name).fetch("https://object/", { method: "POST", body: JSON.stringify(call) });

export default {
  async fetch(request, { KEY_HASH, UNTIL, DIRECTORY, HOUSEHOLD, BACKUPS }) {
    const key = new TextEncoder().encode(request.headers.get("Authorization") ?? "");
    const hash = await crypto.subtle.digest("SHA-256", key);
    const right = Uint8Array.fromHex(KEY_HASH ?? "");
    const open = Date.now() < Number(UNTIL); // never, if either wasn't deployed with it
    if (!open || right.length !== 32 || !crypto.subtle.timingSafeEqual(hash, right)) return new Response(null, { status: 404 });

    const [, what, name, how] = new URL(request.url).pathname.split("/");
    if (what === "families") return objectOf(DIRECTORY, "directory", "Homes");
    if (what === "backups") {
      const all = [];
      for (let page; !page || page.truncated; ) {
        page = await BACKUPS.list({ cursor: page?.cursor, include: ["customMetadata"] });
        all.push(...page.objects.map(({ key, size, customMetadata }) => ({ backup: key, size, ...customMetadata })));
      }
      return Response.json(all);
    }
    if (what === "ask" && name) return objectOf(HOUSEHOLD, name, { Operator: await request.json() });
    if (what === "import" && ["keep", "try"].includes(how)) {
      // The file is the body and goes through as it comes, so the question is in a header.
      const call = new TextEncoder().encode(JSON.stringify({ Operator: { Import: { keep: how === "keep" } } }));
      const headers = { "X-Call": call.toBase64({ alphabet: "base64url", omitPadding: true }) };
      return HOUSEHOLD.getByName(name).fetch("https://object/", { method: "POST", headers, body: request.body });
    }
    return new Response(null, { status: 404 });
  },
};
