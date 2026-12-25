/** Chat answers that arrive in pieces (server-sent events). Pages with a client of their own use this as well. */
import { NanoodleError } from "./errors.mjs";

const isRecord = (value) => !!value && typeof value === "object" && !Array.isArray(value);

/** A provider may answer in one piece although a stream was asked for. */
export const isChatStream = (r) => !!r.body && /^text\/event-stream\b/i.test(r.headers?.get?.("content-type") || "");

/**
 * Put the pieces together into the JSON object that the same request gives without streaming.
 * onText hears { text, reasoning } so far. It never throws: whatever goes wrong comes back as `error`,
 * beside the part that arrived, because that part can hold the price.
 */
export async function readChatStream(r, onText) {
  const json = {}, said = { text: "", reasoning: "" }, decoder = new TextDecoder();
  let finish = null, ended = false, refused = null, rest = "", error = null;
  const line = (text) => {
    if (!text.startsWith("data:")) return; // a comment keeps the line open
    const data = text.slice(5).trim();
    if (data === "[DONE]") { ended = true; return; }
    let piece;
    try { piece = JSON.parse(data); } catch { return; }
    if (!isRecord(piece)) return;
    const { choices, ...other } = piece, choice = choices?.[0];
    // The price and the usage come with the last pieces. An empty field does not wipe out a known one.
    for (const [key, value] of Object.entries(other)) if (value != null) json[key] = value;
    if (piece.error) refused = piece.error;
    if (typeof choice?.delta?.content === "string") said.text += choice.delta.content;
    const thought = choice?.delta?.reasoning ?? choice?.delta?.reasoning_content;
    if (typeof thought === "string") said.reasoning += thought;
    finish = choice?.finish_reason ?? finish;
  };
  try {
    const reader = r.body.getReader();
    for (let part; !(part = await reader.read()).done;) {
      const lines = (rest + decoder.decode(part.value, { stream: true })).split(/\r?\n/), before = said.text.length + said.reasoning.length;
      rest = lines.pop();
      lines.forEach(line);
      if (said.text.length + said.reasoning.length > before) try { onText?.({ ...said }); } catch { /* a listener never disturbs what is paid for */ }
    }
    line(rest);
  } catch (e) { error = e; }
  if (refused) error = new NanoodleError("the provider stopped the answer: " + String(refused.message ?? refused).slice(0, 300), { code: "http" });
  else if (!error && !ended && !finish) error = new NanoodleError("the answer broke off before its end. It may have been billed", { code: "network" });
  json.choices = [{ message: { content: said.text, ...(said.reasoning && { reasoning: said.reasoning }) }, finish_reason: finish }];
  return { json, error };
}
