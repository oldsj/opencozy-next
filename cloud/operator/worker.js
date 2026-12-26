// Hands the operator's questions to the app's objects, which no request from outside can reach otherwise. It signs
// them as the app does. It answers only to the one person whom Cloudflare Access lets through (`access.js`), and only
// until its time is up. It logs nothing.
import { isOperator } from "./access.js";
import { signed } from "./signed.js";

export default {
  async fetch(request, env) {
    const open = Date.now() < Number(env.UNTIL); // never, if it was deployed without
    // Their browser may be signed in too, but a page that is open there can't send this header.
    const program = request.headers.get("X-Operator") === "ask";
    if (!open || !program || !(await isOperator(request, env))) return new Response(null, { status: 401 });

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
        page = await env.BACKUPS.list({ cursor: page?.cursor, include: ["customMetadata"] });
        all.push(...page.objects.map(({ key, size, customMetadata }) => ({ backup: key, size, ...customMetadata })));
      }
      return Response.json(all);
    }
    if (what === "ask" && name) return objectOf("HOUSEHOLD", name, { Operator: await request.json() });
    if (what === "import" && ["keep", "try"].includes(how)) return objectOf("HOUSEHOLD", name, { Operator: { Import: { keep: how === "keep" } } }, request.body);
    return new Response(null, { status: 404 });
  },
};
