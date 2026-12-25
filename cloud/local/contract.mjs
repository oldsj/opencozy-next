// The contract, read by itself: what the tests expect comes from here and not from the code they test.
import { readFileSync } from "node:fs";
import { parse } from "yaml";

const contract = parse(readFileSync(new URL("../../api/openapi.yaml", import.meta.url), "utf8"));

/** What a `$ref` stands for. */
export function resolve(value) {
  if (!value?.$ref) return value;
  const path = value.$ref.slice(2).split("/");
  return resolve(path.reduce((at, name) => at[name.replaceAll("~1", "/")], contract));
}

export const KINDS = ["adult", "phone", "display", "device", "device-web", "service", "assistant"];

export const operations = Object.entries(contract.paths).flatMap(([path, item]) =>
  ["get", "post", "put", "patch", "delete"]
    .filter((method) => item[method])
    .map((method) => {
      const one = item[method];
      const body = resolve(one.requestBody)?.content["application/json"];
      const parameters = [...(item.parameters ?? []), ...(one.parameters ?? [])].map(resolve);
      return {
        id: one.operationId,
        method: method.toUpperCase(),
        path,
        // The IDs in the path. A date names nobody's thing.
        names: parameters.filter((parameter) => parameter.in === "path" && resolve(parameter.schema).format === "uuid").map((parameter) => parameter.name),
        query: parameters.filter((parameter) => parameter.in === "query" && parameter.required),
        actors: one["x-actors"].filter((actor) => actor !== "public"),
        scopes: one["x-scopes"] ?? [],
        displayScopes: one["x-display-scopes"] ?? [],
        child: one["x-child-param"],
        recent: one["x-recent-auth"] === true,
        command: one["x-command"] === true,
        example: body?.example ?? Object.values(body?.examples ?? {}).map(resolve)[0]?.value,
        schema: resolve(body?.schema),
      };
    }),
);

export const SCOPES = [...new Set(operations.flatMap((one) => [...one.scopes, ...one.displayScopes]))];

/** What nobody has written yet, as the household lists it. */
const source = readFileSync(new URL("../crates/worker/src/household/mod.rs", import.meta.url), "utf8");
const list = /pub const NOT_READY: &\[Operation\] = &\[(.*?)\n\];/s.exec(source)[1];
export const notReady = new Set([...list.matchAll(/Operation::(\w)(\w+),/g)].map(([, first, rest]) => first.toLowerCase() + rest));
