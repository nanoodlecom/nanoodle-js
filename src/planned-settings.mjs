/**
 * What is known before a run about the text wires into settings (wired-settings.mjs): the texts of Text, Choice and Document
 * inputs that no other step fills. So a wire that is sure to fail stops the run before anything is paid, and the estimate
 * knows the length that a Choice sets.
 */
import { catItem, MODEL_KINDS } from "./catalog.mjs";
import { documentText } from "./documents.mjs";
import { isQuietText } from "./quiet-wires.mjs";
import { settingKit } from "./setting-kit.mjs";
import { isSettingPort, optionKey } from "./setting-ports.mjs";
import { chosenOption, scalarText, storedFieldValue } from "./values.mjs";
import { checkOptionWire, fillWiredSettings, unread } from "./wired-settings.mjs";
import { fitWiredModel } from "./wired-model.mjs";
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

/** Throw when a wire that is sure to bring a text goes into a setting, and no list says what the model takes. */
export function refuseUnread(type, wires, isSure) {
  if (settingWires(type, wires).some(isSure)) throw unread();
}

/** The model that a step will run, or undefined when an earlier step still has to name it. */
export function plannedModel(fields, wires, textOf) {
  const named = wires.filter(({ to }) => to.port === "model").map(textOf).filter((text) => text !== null);
  return named.length ? (named.length === 1 ? named[0]?.trim() : undefined) : String(fields.model ?? "").trim();
}

/** The saved values below these wires, read as they are without a wire. */
export function storedSettings(node, fields, wires, defaults) {
  const plain = wires.map(({ to }) => to.port).filter((port) => !optionKey(port));
  return { ...fields, ...Object.fromEntries(plain.map((port) => [port, storedFieldValue(node, port, fields[port], defaults)])) };
}

const settingWires = (type, wires) => wires.filter(({ to }) => isSettingPort(type, to.port));

/**
 * Does this step wait for the list with its model? Without it nothing says how to read a text for a setting, or whether
 * the model takes a voice sample.
 */
export function lacksList(type, model, wires, catalog) {
  const kind = MODEL_KINDS[type], hasSample = type === "tts" && wires.some(({ to }) => to.port === "audio");
  if (!kind || !(settingWires(type, wires).length || (hasSample && isUnknownSampler(model, catalog)))) return false;
  return model === undefined ? !catalog?.[kind]?.length : model !== "" && !catItem(catalog, kind, model);
}

/**
 * The fields of a step for this model with the texts that are known, and the ports whose wire is settled that way.
 * Throws for a wire that is sure to stop the step.
 */
export function plannedSettings(node, saved, model, wires, textOf, catalog) {
  const setting = settingWires(node.type, wires), texts = new Map(), known = new Set();
  if (!setting.length) return { fields: saved, known };
  const { fields } = fitWiredModel(node, { ...storedSettings(node, saved, setting), model }, { catalog, saved, wired: new Set(["model"]) });
  const kit = settingKit({ type: node.type, fields }, catalog);
  for (const wire of setting) {
    const { port } = wire.to, text = setting.filter(({ to }) => to.port === port).length === 1 ? textOf(wire) : undefined;
    if (kit) checkOptionWire(port, kit);
    if (text !== undefined) known.add(port);
    if (text != null) texts.set(port, text);
  }
  return { fields: fillWiredSettings(node.type, fields, texts, kit), known };
}

/** The steps of a graph for the estimate, with the texts that such inputs hold in the settings they are wired to. */
export function withKnownSettings({ nodes, links }, catalog) {
  const byId = new Map(nodes.map((n) => [n.id, n])), inbound = new Map(nodes.map((n) => [n.id, []]));
  for (const link of links ?? []) inbound.get(link?.to?.node)?.push(link);
  const textOf = ({ from }) => sureText(byId.get(from?.node), from?.port, byId.get(from?.node)?.fields ?? {}, inbound.get(from?.node)?.length > 0);
  return nodes.map((node) => {
    const wires = inbound.get(node.id), fields = node.fields ?? {}, model = plannedModel(fields, wires, textOf);
    if (model === undefined || !settingWires(node.type, wires).length) return node;
    // The run says what is wrong with a wire. The price is then the one of the saved settings.
    try { return { ...node, fields: plannedSettings(node, fields, model, wires, textOf, catalog).fields }; } catch { return node; }
  });
}
