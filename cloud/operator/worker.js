// Hands the operator's questions to the app's objects, which no request from outside can reach otherwise. It signs
// them as the app does. It answers only to the key that `ask.mjs` made for this one time, and only until its time is
// up. It logs nothing.
import { signed } from "./signed.js";

export default {
  async fetch(request, env) {
    const { KEY_HASH, UNTIL, BACKUPS } = env;
    const key = new TextEncoder().encode(request.headers.get("Authorization") ?? "");
    const hash = await crypto.subtle.digest("SHA-256", key);
    const right = Uint8Array.fromHex(KEY_HASH ?? "");
    const open = Date.now() < Number(UNTIL); // never, if either wasn't deployed with it
    if (!open || right.length !== 32 || !crypto.subtle.timingSafeEqual(hash, right)) return new Response(null, { status: 404 });

    /** Asks an object. A file is the body and goes through as it comes, so the question is in a header then. */
    const objectOf = async (binding, name, question, file) => {
      const [object, call] = [env[binding].getByName(name), JSON.stringify(question)];
      const headers = { "X-Signed": await signed(env.OBJECT_KEY, binding, object.id, call) };
      if (file !== undefined) headers["X-Call"] = new TextEncoder().encode(call).toBase64({ alphabet: "base64url", omitPadding: true });
      return object.fetch("https://object/", { method: "POST", headers, body: file === undefined ? call : file });
    };
    const [, what, name, how] = new URL(request.url).pathname.split("/");
    if (what === "families") return objectOf("DIRECTORY", "directory", "Homes");
    if (what === "backups") {
      const all = [];
      for (let page; !page || page.truncated; ) {
        page = await BACKUPS.list({ cursor: page?.cursor, include: ["customMetadata"] });
        all.push(...page.objects.map(({ key, size, customMetadata }) => ({ backup: key, size, ...customMetadata })));
      }
      return Response.json(all);
    }
    if (what === "ask" && name) return objectOf("HOUSEHOLD", name, { Operator: await request.json() });
    if (what === "import" && ["keep", "try"].includes(how)) return objectOf("HOUSEHOLD", name, { Operator: { Import: { keep: how === "keep" } } }, request.body);
    return new Response(null, { status: 404 });
  },
};
