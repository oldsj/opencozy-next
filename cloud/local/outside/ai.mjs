// The AI services, as far as somebody who asks one question at a time knows them: Anthropic, OpenAI, and one that
// speaks like OpenAI. They check what the real ones check. What answers is no AI, only a few rules, and it says so.
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";

const ANTHROPIC = "https://api.anthropic.com";
const OPENAI = "https://api.openai.com";
export const COMPATIBLE = "https://ai.example.test";
export const address = [ANTHROPIC, OPENAI, COMPATIBLE];
export const vars = { AI_HELP: "on" };

/** Every request that came: `{ url, key, text, body }`. */
export const asked = [];
/** For a test: `answer(request)` answers in place of the service, unless it gives nothing. `slow` is in milliseconds. */
export const now = { answer: undefined, slow: 0 };

/** Whether a model takes `effort` and a schema. Any other name is no model. */
const MODELS = {
  [ANTHROPIC]: { "claude-opus-5-6": [true, true], "claude-haiku-5-5": [true, true], "claude-haiku-4-5": [false, true] },
  [OPENAI]: { "gpt-made-up": [] },
  [COMPATIBLE]: { "made-up/small": [] },
};

export async function answer(request) {
  const { origin, pathname: path } = new URL(request.url);
  const pathname = path.replace(/^\/other/, ""); // a second address, for a second service of the same kind
  const key = request.headers.get("x-api-key") ?? /^Bearer (.+)$/.exec(request.headers.get("authorization"))?.[1];
  const text = await request.text();
  const heard = { url: request.url, key, text, body: text ? JSON.parse(text) : undefined };
  asked.push(heard);
  const instead = await now.answer?.(heard);
  if (instead) return instead;
  if (now.slow) await wait(now.slow);
  if (!key?.startsWith("made-up-")) return no(origin, 401, "authentication_error");
  const models = MODELS[origin];
  if (origin === ANTHROPIC) {
    if (request.headers.get("anthropic-version") !== "2026-10-21") return no(origin, 400, "invalid_request_error");
    const id = /^\/v1\/models\/([^/]+)$/.exec(pathname)?.[1];
    if (id) return models[id] ? Response.json(described(id, models[id])) : no(origin, 404, "not_found_error");
    return request.method === "POST" && pathname === "/v1/messages" ? messages(heard.body, models) : no(origin, 404, "not_found_error");
  }
  if (pathname === "/v1/models") return Response.json({ object: "list", data: Object.keys(models).map((id) => ({ id, object: "model" })) });
  return request.method === "POST" && pathname === "/v1/chat/completions" ? completions(heard.body, models, origin) : no(origin, 404, "unknown_url");
}

const described = (id, [effort, schema]) => ({ type: "model", id, capabilities: { effort: { supported: effort }, structured_outputs: { supported: schema } } });

/** An error as this service writes it. */
export function no(origin, status, type, more = {}, headers = {}) {
  const error = { type, message: "Refused by a stand-in", ...more };
  return Response.json(origin === ANTHROPIC ? { type: "error", error } : { error: { code: type, ...error } }, { status, headers });
}

function messages({ model, max_tokens, system, messages, output_config: { effort, format, ...more } = {}, ...others }, models) {
  const wrong = () => no(ANTHROPIC, 400, "invalid_request_error");
  const [one] = messages ?? [];
  if (!models[model]) return no(ANTHROPIC, 404, "not_found_error");
  if (Object.keys({ ...others, ...more }).length || !(max_tokens > 0) || typeof system !== "string") return wrong();
  if (messages.length !== 1 || one.role !== "user" || !one.content) return wrong();
  if (effort && (!models[model][0] || !["low", "medium", "high", "xhigh", "max"].includes(effort))) return wrong();
  if (format && (format.type !== "json_schema" || !strict(format.schema))) return wrong();
  const text = JSON.stringify(reply(one.content));
  return Response.json({ ...said(model, [{ type: "thinking", thinking: "", signature: "made up" }, { type: "text", text }]), usage: { input_tokens: 1500, output_tokens: 200 } });
}

/** A whole answer of Anthropic's. */
export const said = (model, content, stop_reason = "end_turn") => ({ id: `msg_${randomUUID()}`, type: "message", role: "assistant", model, content, stop_reason, usage: { input_tokens: 10, output_tokens: 10 } });

function completions({ model, messages, max_tokens, max_completion_tokens, response_format, store, ...others }, models, origin) {
  const wrong = () => no(origin, 400, "invalid_request_error");
  const ours = origin === OPENAI;
  if (!models[model]) return no(origin, 404, "model_not_found");
  if (Object.keys(others).length || messages?.map(({ role }) => role).join() !== "system,user") return wrong();
  if (ours) {
    // Left out, some accounts would keep what is said. The real one takes it without: this one mustn't.
    if (store !== false || max_tokens !== undefined || !(max_completion_tokens > 0)) return wrong();
    const { type, json_schema: { name, strict: exact, schema } = {} } = response_format ?? {};
    if (type !== "json_schema" || !name || exact !== true || !strict(schema)) return wrong();
  } else if (store !== undefined || response_format || max_completion_tokens !== undefined || !(max_tokens > 0)) return wrong();
  const json = JSON.stringify(reply(messages[1].content));
  const content = ours ? json : `Here it is:\n\`\`\`json\n${json}\n\`\`\``;
  return Response.json({
    id: `chatcmpl-${randomUUID()}`,
    object: "chat.completion",
    model,
    choices: [{ index: 0, message: { role: "assistant", content, refusal: null }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1500, completion_tokens: 200, total_tokens: 1700 },
  });
}

/** What both services take: every object is closed and names all of its fields, and there are no limits. */
function strict(schema) {
  if (schema?.anyOf) return Object.keys(schema).length === 1 && schema.anyOf.every(strict);
  const { type, properties, required, additionalProperties, items, enum: _, ...others } = schema ?? {};
  if (!type || Object.keys(others).length) return false;
  if (type === "array") return strict(items);
  if (type !== "object") return true;
  const names = Object.keys(properties);
  return additionalProperties === false && names.length === required?.length && names.every((name) => required.includes(name) && strict(properties[name]));
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const plus = (date, days) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
const dayOf = (date) => DAYS[new Date(date).getUTCDay()];
/** "Tuesday", "tomorrow" or nothing in a question, as a date. */
function dayIn(question, today) {
  if (/tomorrow/i.test(question)) return plus(today, 1);
  const named = DAYS.findIndex((day) => new RegExp(day, "i").test(question));
  return named < 0 ? today : plus(today, (named - new Date(today).getUTCDay() + 7) % 7);
}

/** What it says to a message of ours. It goes only by the message, as a real one would. */
function reply(message) {
  const { question, today, family } = JSON.parse(message);
  const asks = (words) => words.test(question);
  const day = dayIn(question, today);
  const nextWeek = asks(/next week/i);
  const monday = plus(today, -((new Date(today).getUTCDay() + 6) % 7) + (nextWeek ? 7 : 0));
  const dinner = asks(/dinner|meal|cook|eat|lunch|breakfast/i);
  const plan = asks(/plan|suggest|idea|make|give|what could/i) || (dinner && nextWeek);
  const chores = asks(/chore|turn|done|left to do|routine|help/i);
  const points = asks(/point|reward|afford|save/i);
  const week = asks(/week/i);
  if (!family) return first({ dinner, chores, points, week, day, monday, today, asks });

  const lines = [];
  const suggestions = [];
  const name = (code) => family.children?.find((child) => child.code === code)?.name;
  if (family.meals) {
    const dinners = ["Vegetable curry", "Tomato soup and toast", "Rice and beans", "Pasta with spinach", "Omelets", "Baked fish", "Homemade pizza"];
    const free = family.meals.filter(({ date, dinner }) => !dinner && date >= today);
    if (plan) for (const [n, { date }] of free.slice(0, 7).entries()) suggestions.push(suggest({ kind: "meal", title: dinners[n], date, slot: "dinner" }));
    const there = family.meals.filter((one) => one.dinner && (week || one.date === day)).map((one) => `${one.weekday}: ${one.dinner.title}.`);
    lines.push(...(suggestions.length ? ["I can suggest these dinners, and you add those you like."] : there.length ? there : ["No dinner is planned there yet."]));
  }
  if (family.day) {
    const { date, weekday, list } = family.day;
    if (plan) {
      for (const [n, { code }] of family.children.entries()) suggestions.push(suggest({ kind: "chore", title: ["Water the plants", "Sweep the porch", "Sort the socks"][n % 3], child: code, points: 3, date }));
      lines.push(`I can suggest one chore for each on ${weekday}, and you add them.`);
    } else if (list.length === 0) lines.push(`Nobody has a chore on ${weekday}.`);
    else for (const { code } of family.children) {
      const mine = list.filter(({ child }) => child === code);
      const open = mine.filter(({ state }) => state === "open").map(({ title }) => title);
      lines.push(open.length ? `${name(code)} still has: ${open.join(", ")}.` : `${name(code)} has nothing left on ${weekday}.`);
    }
  }
  if (family.calendar) {
    const { events } = family.calendar;
    lines.push(events.length ? "In the calendar:" : "The calendar is empty then.");
    for (const { title, from, allDay } of events.slice(0, 6)) lines.push(`${dayOf(from.slice(0, 10))}${allDay ? "" : ` ${from.slice(11)}`}: ${title ?? "busy"}.`);
  }
  if (family.points) {
    for (const { child, points } of family.points.children) lines.push(`${name(child)} has ${points} points.`);
    const [cheapest] = [...family.points.rewards].sort((a, b) => a.price - b.price);
    if (cheapest) lines.push(`The smallest reward is "${cheapest.title}" for ${cheapest.price}.`);
  }
  return { answer: `This is a pretend answer, no AI has seen it. ${lines.join(" ")}`, suggestions };
}

const suggest = (one) => ({ date: null, slot: null, child: null, points: null, weekdays: null, ...one });

function first({ dinner, chores, points, week, day, monday, today, asks }) {
  const wants = { answer: null, parts: [], day: null, from: null, to: null, weeks: [] };
  if (dinner) return { ...wants, parts: ["meals"], weeks: [week ? monday : day] };
  if (points) return { ...wants, parts: ["points"] };
  if (chores) return { ...wants, parts: ["day"], day };
  if (week || asks(/weekend/i)) return { ...wants, parts: ["calendar"], from: monday > today ? monday : today, to: plus(monday, 6) };
  if (asks(/today|tomorrow|day|on\b/i)) return { ...wants, parts: ["day", "calendar"], day, from: day, to: day };
  return { ...wants, answer: "This is a pretend answer, no AI has seen it. Ask me about tomorrow, this week, next week's dinners, chores for Saturday, or points." };
}
