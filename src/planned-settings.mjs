/**
 * What is known before a run about the text wires into settings (wired-settings.mjs): the texts of Text, Choice and Document
 * inputs that no other step fills. So a wire that is sure to fail stops the run before anything is paid, and the estimate
 * knows the length that a Choice sets.
 */
import { catItem, MODEL3D_IMAGE_DEFAULT, MODEL_KINDS } from "./catalog.mjs";
import { documentText } from "./documents.mjs";
import { fabricVersions } from "./fabric.mjs";
import { isFieldWire } from "./graph.mjs";
import { isMeshLink } from "./model3d-request.mjs";
import { PIXVERSE_V7 } from "./pixverse.mjs";
import { isQuietText } from "./quiet-wires.mjs";
import { settingKit } from "./setting-kit.mjs";
import { isSettingPort, optionKey } from "./setting-ports.mjs";
import { QWEN_ASR } from "./transcript.mjs";
import { chosenOption, scalarText, storedFieldValue, wiredFieldValue } from "./values.mjs";
import { paramsOf, speakerKey, talkKey, voicePairRow } from "./video-jobs.mjs";
import { checkOptionWire, checkSwitchWire, fillWiredSettings, unread } from "./wired-settings.mjs";
import { fitWiredModel } from "./wired-model.mjs";
import { bringsMusicFile } from "./music-files.mjs";
import { isUnknownSampler } from "./voice-sample.mjs";

/**
 * What a step brings on the wires of this port: null for an optional input that was left empty, which leaves a field alone
 * (quiet-wires.mjs), and undefined when only the run can tell. The document of a Document input is its data: URL.
 */
export function sureText(source, port, fields, isFilled) {
  if (isFilled) return undefined;
  let held;
  if (source?.type === "text") held = fields.text ?? "";
  else if (source?.type === "choice") held = chosenOption(fields) ?? "";
  else if (source?.type === "dupload") held = port === "text" ? documentText(fields.document) : fields.document ?? "";
  if (held === undefined) return undefined;
  return isQuietText(source, port, held) ? null : String(scalarText(held));
}

/** What all wires into this port bring, as sureText says it. Which of two texts comes, only the run can tell. */
export function broughtTo(port, wires, textOf) {
  const texts = [...new Set(wires.filter(({ to }) => to.port === port).map(textOf).filter((text) => text !== null))]; // two wires can bring the same one
  return texts.length > 1 ? undefined : texts.length ? texts[0] : null;
}

/** Throw when a wire that is sure to bring a text goes into a setting, and no list says what the model takes. */
export function refuseUnread(type, wires, isSure) {
  if (settingWires(type, wires).some(isSure)) throw unread();
}

/** The model that a step will run, or undefined when an earlier step still has to name it. `wires`: those into its fields. */
export function plannedModel(fields, wires, textOf) {
  const named = broughtTo("model", wires, textOf);
  return named === null ? String(fields.model ?? "").trim() : named?.trim();
}

/** The saved values below these wires, read as they are without a wire. */
export function storedSettings(node, fields, wires, defaults) {
  const plain = wires.map(({ to }) => to.port).filter((port) => !optionKey(port));
  return { ...fields, ...Object.fromEntries(plain.map((port) => [port, storedFieldValue(node, port, fields[port], defaults)])) };
}

const settingWires = (type, wires) => wires.filter(({ to }) => isSettingPort(type, to.port));

/**
 * Does this step wait for the list with its model? Without it nothing says how to read a text for a setting, or whether
 * the model takes a voice sample, a picture or a video. Chat uses a supplied list without requesting one.
 * `counts` also covers how many pictures the model makes (picture-sets.mjs), how long the parts of a text or a
 * recording may be, or how to ask for a job.
 */
export function lacksList(type, model, wires, catalog, counts) {
  const kind = MODEL_KINDS[type], hasSample = type === "tts" && wires.some(({ to }) => to.port === "audio");
  // Its only language and output are known. The upload still checks the list for large recordings.
  if (type === "transcribe" && model === QWEN_ASR) return false;
  if (!kind || type === "llm" || !(counts || settingWires(type, wires).length || (hasSample && isUnknownSampler(model, catalog)) || bringsMusicFile(type, wires))) return false;
  if (model === undefined) return !catalog?.[kind]?.length;
  const id = model || (type === "model3d" ? MODEL3D_IMAGE_DEFAULT : "");
  return id !== "" && !catItem(catalog, kind, id);
}

/**
 * The fields of a step for this model with the texts that are known, and the ports whose wire is settled that way.
 * Throws for a wire that is sure to stop the step.
 */
export function plannedSettings(node, saved, model, wires, textOf, catalog) {
  const setting = settingWires(node.type, wires), texts = new Map(), known = new Set(wires.some(({ to }) => to.port === "model") ? ["model"] : []);
  if (!setting.length && !known.size) return { fields: saved, known };
  const { fields } = fitWiredModel(node, { ...storedSettings(node, saved, setting), model }, { catalog, saved, wired: new Set(["model"]) });
  const kit = settingKit({ type: node.type, fields }, catalog);
  for (const { to: { port } } of setting) {
    const key = optionKey(port), text = broughtTo(port, setting, textOf);
    if (kit) checkOptionWire(port, kit);
    // An option that only other models have is left out, whatever the text.
    if (text !== undefined || (key && kit && !Object.hasOwn(kit.entry.params, key))) known.add(port);
    if (text != null) texts.set(port, text);
  }
  return { fields: fillWiredSettings(node.type, fields, texts, kit), known };
}

/** Throw when one of these wires, which bring the yes or no of a step, goes into a switch of this model. */
export function refuseAnswers(type, fields, model, wires, catalog) {
  const into = settingWires(type, wires), own = { ...fields, model }, kit = into.length ? settingKit({ type, fields: own }, catalog) : null;
  if (kit) for (const { to } of into) checkSwitchWire(type, to.port, kit, own);
}

/** These video options affect which inputs can be sent as well as the price. */
export function videoSelector(type, model, catalog) {
  if (model === PIXVERSE_V7 && MODEL_KINDS[type] === "video") return "provider";
  if (type === "lipsync") {
    const row = catItem(catalog, "video", model);
    if (fabricVersions(type, row)) return "version";
    if (voicePairRow(row)) return speakerKey(paramsOf(row));
  }
}

/** The steps of a graph for the estimate, with the model and the settings that such inputs give them. */
export function withKnownSettings({ nodes, links }, catalog, prepare = node => node) {
  const byId = new Map(nodes.map((n) => [n.id, n])), inbound = new Map(nodes.map((n) => [n.id, []]));
  for (const link of links ?? []) inbound.get(link?.to?.node)?.push({ from: {}, ...link });
  const textOf = ({ from }) => sureText(byId.get(from.node), from.port, byId.get(from.node)?.fields ?? {}, inbound.get(from.node)?.length > 0);
  return nodes.map((original) => {
    let node = prepare(original);
    const wires = inbound.get(node.id).filter((wire) => isFieldWire(node, wire, byId.get(wire.from.node)) && !isMeshLink(node, wire, () => textOf(wire)));
    const fields = node.fields ?? {}, model = plannedModel(fields, wires, textOf);
    if (model === undefined) return node;
    // The run says what is wrong with a wire. The price is then the one of the saved settings.
    try {
      // First replace the whole options object, then apply individual setting wires.
      const row = node.type === "lipsync" && catItem(catalog, "video", model);
      const portrait = row && (voicePairRow(row) || talkKey({ params: paramsOf(row) }));
      const json = portrait || videoSelector(node.type, model, catalog) ? broughtTo("modelOpts", wires, textOf) : null;
      if (json != null) node = prepare({ ...node, fields: { ...fields, model, modelOpts: wiredFieldValue(node, "modelOpts", json) } });
      return { ...node, fields: plannedSettings(node, node.fields ?? {}, model, wires, textOf, catalog).fields };
    } catch { return node; }
  });
}
