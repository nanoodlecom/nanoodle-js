import { isAnswer, isRunIf } from "./branches.mjs";
import { model3dInputMods, modelOpts, takesNoPrompt } from "./catalog.mjs";
import { NanoodleError } from "./errors.mjs";
import { displayName, EDIT_IMG_RE, inspectionHint, lockedNode, nodeName, optionalNode, outputPorts, portIdx, topoSort, wiredFramesFloor, MAX_FRAMES, keyframePorts, soundPorts } from "./graph.mjs";
import { endpointOutPort } from "./endpoint.mjs";
import { CHARACTER_SLICE_DEFAULTS } from "./sprite-slices.mjs";
import { ASSET_STEPS, INK_DEFAULTS, INPUT_SPECS, SETTING_SPECS, keyframeSetting, mixSettings } from "./io-specs.mjs";
import { savedFields } from "./texture-recipe.mjs";
import { shotsForPrompt, videoEntry } from "./video-reference.mjs";
import { MEDIA_INPUT_KINDS, choiceOptions, fieldValue, scalarText, wholeNumber } from "./values.mjs";

export { INPUT_SPECS, SETTING_SPECS, MEDIA_INPUT_KINDS };

// Allocate the final key, not just a count of the unsuffixed name: an authored
// "Out 2" can otherwise collide with the suffix generated for a second "Out".
//
// Each key is the first of "Base", "Base 2", "Base 3", … that is not used yet
// and not reserved for another owner. `reserved` maps a lowercase key to the
// owner allowed to take it, or to null when nobody may. Trying the suffixes
// one by one for every entry made a graph that repeats one name thousands of
// times quadratic to load, so the allocator remembers, per lowercase name,
// the first suffix that is neither used nor reserved at all. Keys reserved for
// this owner are checked separately: there are at most a couple per owner.
function keyAllocator(reserved) {
  const used = new Set();
  const next = new Map();
  const owned = new Map();
  for (const [key, owner] of reserved) {
    if (owner == null) continue;
    if (!owned.has(owner)) owned.set(owner, []);
    owned.get(owner).push(key);
  }
  return (base, owner) => {
    const lower = base.toLowerCase();
    const candidate = (suffix) => (suffix === 1 ? base : base + " " + suffix);
    let suffix = next.get(lower) || 1;
    for (let key = candidate(suffix).toLowerCase(); used.has(key) || reserved.has(key); key = candidate(++suffix).toLowerCase());
    next.set(lower, suffix);
    for (const key of owned.get(owner) || []) {
      if (used.has(key)) continue;
      let s = key === lower ? 1 : null;
      const tail = key.startsWith(lower + " ") ? key.slice(lower.length + 1) : "";
      if (/^[1-9]\d*$/.test(tail) && String(Number(tail)) === tail && Number(tail) >= 2) s = Number(tail);
      if (s != null && s < suffix && candidate(s).toLowerCase() === key) suffix = s;
    }
    const key = candidate(suffix);
    used.add(key.toLowerCase());
    return key;
  };
}

/** Lookups for the wires of a graph, so per-node questions do not rescan every link. */
function wireIndex(graph) {
  const into = new Map(), from = new Map();
  for (const l of graph.links) {
    if (!into.has(l.to.node)) into.set(l.to.node, new Set());
    into.get(l.to.node).add(l.to.port);
    if (!from.has(l.from.node)) from.set(l.from.node, []);
    from.get(l.from.node).push(l);
  }
  return {
    fed: (id, port) => into.has(id) && into.get(id).has(port),
    ports: (id) => [...into.get(id) ?? []],
    /** The graph restricted to wires leaving `id`. */
    outgoing: (id) => ({ links: from.get(id) || [] }),
  };
}

// Empty lists and singleton chains ending in an empty item inherit defaults.
// Two or more items always put a comma in their string representation.
function hasSavedValue(value) {
  let seen;
  while (Array.isArray(value)) {
    if (value.length !== 1) return value.length > 1;
    // The public derive helpers can receive a JS object without loading JSON.
    seen ??= new Set();
    if (seen.has(value)) return false;
    seen.add(value);
    value = value[0];
  }
  return value != null && value !== "";
}

/* ============================== INPUTS ============================== */

/**
 * Derive the workflow's user inputs: INPUT_SPECS fields not fed by a wire, plus the
 * inpaint / choice special cases. Each entry gets a unique friendly `key`.
 * @returns [{ key, nodeId, field, kind, label, optional, def, options?, title }]
 */
export function deriveInputs(graph, catalog = null) {
  const { fed, ports } = wireIndex(graph);
  const entries = [];
  const mk = (n, field, label, kind, optional, specDef) => {
    const cur = savedFields(n)[field];
    return {
      nodeId: n.id, field, label, kind, optional: !!optional || optionalNode(n),
      def: hasSavedValue(cur) ? scalarText(cur) : specDef,
      title: displayName(n), _node: n,
    };
  };
  for (const n of graph.nodes) {
    if (n.unknown) continue;
    // fields.locked: the node's fields are fixed by the graph — never surfaced as inputs,
    // so runs use the stored values.
    if (lockedNode(n)) continue;
    if (n.type === "model3d") {
      const mods = model3dInputMods(catalog, inspectionHint(n.fields.model)), wired = fed(n.id, "model"); // a 3D file, or the name of a model that needs something else
      const pictureWired = ports(n.id).some((port) => EDIT_IMG_RE.test(port)), pictured = pictureWired || !!String(inspectionHint(n.fields.image) ?? "").trim();
      if (mods.image && !fed(n.id, "image") && (mods.mesh || !mods.text || catalog || n.fields.image)) {
        entries.push(mk(n, "image", "Image", "image", mods.text || mods.mesh || wired || pictureWired));
      }
      if (mods.text && !fed(n.id, "prompt")) entries.push(mk(n, "prompt", "Prompt", "textarea", (mods.image && pictured) || wired));
      continue;
    }
    if (n.type === "inpaint") {
      if (!fed(n.id, "prompt")) entries.push(mk(n, "prompt", "What to paint in", "textarea", !fed(n.id, "model") && takesNoPrompt(catalog, inspectionHint(n.fields.model))));
      // image and/or mask surface whenever not wired (SPEC-io). The app's combined brush widget
      // captures both at once when neither is wired; the library derives two plain image inputs —
      // dropping the mask half would make such graphs un-runnable (the sink needs a mask, and
      // "n.mask" wouldn't even resolve as an input key).
      const imgFed = fed(n.id, "image"), maskFed = fed(n.id, "mask");
      if (!imgFed) entries.push(mk(n, "image", maskFed ? "Image" : "Image — the picture to repaint", "image", false));
      if (!maskFed) entries.push(mk(n, "mask", "Mask (white = repaint)", "image", false));
      continue;
    }
    if (n.type === "choice") {
      if (fed(n.id, "selected")) continue;
      // Options that arrive on a wire are not known yet, so neither is the choice.
      const wiredOptions = fed(n.id, "options");
      const options = wiredOptions ? [] : choiceOptions(n.fields);
      const e = { ...mk(n, "selected", "Choice", "choice", wiredOptions), options };
      if (wiredOptions) { entries.push(e); continue; }
      // The play page renders this input as a <select>, which always holds a value: an unset or
      // stale `selected` shows (and submits) the FIRST option — mirror that here, matching the
      // choice runner's own fallback, instead of tripping the upfront required-input check.
      if (e.def == null || !options.includes(e.def)) e.def = options[0];
      entries.push(e);
      continue;
    }
    const specs = INPUT_SPECS[n.type];
    if (!specs) continue;
    for (const s of specs) {
      if (fed(n.id, s.f)) continue;
      // A list of shots takes the place of the prompt at some models.
      const shots = n.type === "tvideo" && !fed(n.id, "model") && fed(n.id, "multi_prompt") && shotsForPrompt(n.type, videoEntry(catalog, String(inspectionHint(n.fields.model) ?? "").trim()), modelOpts(n), ["multi_prompt"]);
      const optional = s.optional || shots || (n.type === "endpoint" && s.f === "prompt" && ["text", "image", "audio", "video"].some((port) => fed(n.id, port)));
      // The public link of a 3D input stands in for the file.
      const def = n.type === "mupload" ? String(inspectionHint(n.fields.url) ?? "").trim() || undefined : s.def;
      entries.push(mk(n, s.f, s.label, s.kind, optional, def));
    }
  }
  // Friendly keys: a node's custom name labels its input when it contributes exactly one
  // REQUIRED input (app PR #138) — or exactly one input at all, so an author-optional
  // renamed node (e.g. an optional "Style reference" upload) keeps its name as the key.
  // Otherwise the generic spec label. Suffix collisions with other names or addresses.
  const byNode = new Map();
  for (const e of entries) {
    if (!byNode.has(e.nodeId)) byNode.set(e.nodeId, []);
    byNode.get(e.nodeId).push(e);
  }
  const reserved = new Map();
  const reserve = (address, owner) => {
    const key = address.trim().toLowerCase();
    reserved.set(key, reserved.has(key) && reserved.get(key) !== owner ? null : owner);
  };
  for (const e of entries) {
    reserve(`${e.nodeId}.${e.field}`, e);
    if (byNode.get(e.nodeId).length === 1) reserve(e.nodeId, e);
  }
  for (const { to } of graph.links) {
    if (to.node != null) reserve(`${to.node}.${to.port}`, null);
  }
  const allocate = keyAllocator(reserved);
  for (const e of entries) {
    const nodeEntries = byNode.get(e.nodeId);
    const required = nodeEntries.filter((x) => !x.optional);
    const custom = nodeName(e._node);
    const names = (required.length === 1 && required[0] === e) ||
                  (required.length === 0 && nodeEntries.length === 1);
    e.key = allocate(custom && names ? custom : e.label, e);
  }
  for (const e of entries) delete e._node;
  return entries;
}

const ambiguousName = (message) => new NanoodleError(message, { code: "ambiguous-name" });

function ambiguous(userKey, candidates) {
  return ambiguousName(
    `input "${userKey}" is ambiguous — matches ${candidates.map((c) => `${c.nodeId}.${c.field} ("${c.key}")`).join(", ")}; ` +
    "use the nodeId.field form to disambiguate");
}

function groupBy(items, ...keysOf) {
  const groups = new Map();
  for (const item of items) {
    for (const key of new Set(keysOf.map((keyOf) => keyOf(item)))) {
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
  }
  return groups;
}

const clean = (text) => String(text).trim().toLowerCase();

/**
 * A photo input for a text-or-image 3D step. It is not listed, so that the step's one listed
 * input keeps its name as the key, but the runner takes it and `nodeId.image` addresses it.
 */
function unlistedInputs(graph, inputs, catalog) {
  const steps = graph.nodes.filter((n) => n.type === "model3d" && !lockedNode(n));
  if (!steps.length) return [];
  const taken = new Set(inputs.filter((i) => i.field === "image").map((i) => i.nodeId));
  for (const { to } of graph.links) if (to.port === "image") taken.add(to.node);
  return steps.filter((n) => !taken.has(n.id) && model3dInputMods(catalog, n.fields.model).image).map((n) => ({
    key: `${n.id}.image`, nodeId: n.id, field: "image", label: "Image", kind: "image", optional: true, title: displayName(n),
  }));
}

/** Everything resolveInputKey looks up, built once so that many keys cost one pass over the graph. */
export function inputLookup(graph, inputs, catalog = null) {
  return {
    byKey: groupBy(inputs, (i) => i.key.toLowerCase()),
    byAddress: groupBy([...inputs, ...unlistedInputs(graph, inputs, catalog)], (i) => clean(`${i.nodeId}.${i.field}`)),
    wiredTo: groupBy(graph.links.filter(({ to }) => to.node != null).map(({ to }) => to), (to) => clean(`${to.node}.${to.port}`)),
    byNode: groupBy(inputs, (i) => clean(i.nodeId)),
    byName: groupBy(inputs, ((names) => (i) => names.get(i.nodeId))(new Map(graph.nodes.map((n) => [n.id, nodeName(n).toLowerCase()])))),
    byLabel: groupBy(inputs, (i) => i.label.toLowerCase(), (i) => i.field.toLowerCase()),
  };
}

/**
 * Resolve a user-supplied input name to a derived input entry (case-insensitive, trimmed).
 * Order: derived key → nodeId.field / bare nodeId → node custom name → label/field if unique.
 * Resolving many names: pass one `lookup` from inputLookup.
 */
export function resolveInputKey(graph, inputs, userKey, lookup = inputLookup(graph, inputs)) {
  const spelling = String(userKey).trim();
  const norm = spelling.toLowerCase();
  const found = (group) => group.get(norm) || [];
  const byKey = found(lookup.byKey);
  if (byKey.length === 1) return byKey[0];

  const dot = spelling.lastIndexOf(".");
  if (dot > 0) {
    const head = spelling.slice(0, dot);
    const field = spelling.slice(dot + 1).toLowerCase();
    const canonical = new Map(found(lookup.byAddress).map((i) => [i.nodeId, i]));
    for (const to of found(lookup.wiredTo)) canonical.set(to.node, null);
    const addressed = canonical.has(head) ? [head] : [...canonical.keys()];
    if (addressed.length === 1) {
      const input = canonical.get(addressed[0]);
      if (input) return input;
      throw new NanoodleError(`"${userKey}" is wired from another node in this workflow and can't be supplied as an input (node ${addressed[0]})`,
        { code: "wired", nodeId: addressed[0] });
    }
    if (addressed.length > 1) {
      const keys = addressed.map(id => {
        const input = canonical.get(id);
        return input ? `${id}.${input.field}` : `${id}.${field} (wired)`;
      });
      throw ambiguousName(`input "${userKey}" is ambiguous — matches ${keys.join(", ")}`);
    }
  }
  const byNode = found(lookup.byNode);
  const exact = byNode.filter(i => i.nodeId === spelling);
  const addressed = exact.length ? exact : byNode;
  if (addressed.length === 1) return addressed[0];
  if (addressed.length > 1) throw ambiguous(userKey, addressed);

  for (const named of [norm ? found(lookup.byName) : [], found(lookup.byLabel)]) {
    if (named.length === 1) return named[0];
    if (named.length > 1) throw ambiguous(userKey, named);
  }

  const locked = lockedInput(graph, userKey);
  if (locked) {
    throw new NanoodleError(
      `input "${userKey}" targets locked node ${locked.nodeId} (${locked.title}) — a locked node always runs with its stored fields`,
      { code: "locked", nodeId: locked.nodeId });
  }
  const avail = inputs.map((i) => `"${i.key}"`).join(", ") || "(none)";
  throw new NanoodleError(`unknown input "${userKey}" — available inputs: ${avail}`, { code: "unknown-input" });
}

/** The input this name would address if its node were not locked, or null. */
function lockedInput(graph, userKey) {
  const nodes = graph.nodes.filter(lockedNode).map((n) => ({ ...n, fields: { ...n.fields, locked: false } }));
  if (!nodes.length) return null;
  const unlocked = { nodes, links: graph.links };
  try { return resolveInputKey(unlocked, deriveInputs(unlocked), userKey); } catch { return null; }
}

/* ============================== OUTPUTS ============================== */

/** The steps that need not fill their first output, which only the run knows. */
const FILLS_SOME = ["render3d", "model3d", "compare", "splitsong", "videosound"];

/** The port that has a step's result. An endpoint, Render 3D and Compare fill one of several, and a 3D job need not return a mesh. */
export function mainPort(node, out) {
  const ports = outputPorts(node);
  if (node.type === "endpoint") return endpointOutPort(node, out);
  if (FILLS_SOME.includes(node.type)) return ports.find((p) => Object.hasOwn(out, p.name)) ?? ports[0];
  return ports[0];
}

/**
 * Output nodes = nodes with outputs and no outgoing link (sinks). A wire into "run only if" uses nothing, unless it
 * takes the answer of a step.
 * Keyed by display name; duplicates suffixed " 2", " 3" in topological order. Always also
 * addressable by node id (handled at result-build time).
 * @returns [{ key, nodeId, type, ports }]
 */
export function deriveOutputs(graph) {
  let ordered;
  try { ordered = topoSort(graph); } catch { ordered = graph.nodes; } // cyclic graphs still get keys; run() errors properly
  const wires = wireIndex(graph);
  const sinks = ordered.filter((n) => {
    if (n.unknown) return false;
    return outputPorts(n).length > 0 && !wires.outgoing(n.id).links.some((link) => !isRunIf(link) || isAnswer(link, n));
  });
  // Every sink's id addresses it, so no other sink may take that id as its key.
  const reserved = new Map();
  for (const n of sinks) {
    const id = String(n.id).toLowerCase();
    reserved.set(id, reserved.has(id) && reserved.get(id) !== n.id ? null : n.id);
  }
  const allocate = keyAllocator(reserved);
  return sinks.map((n) => {
    const key = allocate(displayName(n), n.id);
    let ports = outputPorts(n).map((p) => ({ ...p }));
    // vframes grows frame1..frameN from max(fields.frames, wired floor) (mirrors browser)
    if (n.type === "vframes") {
      const authored = Math.max(1, Math.min(MAX_FRAMES, wholeNumber(n.fields?.frames, 1)));
      const count = Math.max(authored, wiredFramesFloor(wires.outgoing(n.id), n.id));
      ports = [];
      for (let i = 1; i <= count; i++) ports.push({ name: "frame" + i, type: "image" });
    }
    // The authored endpoint route predicts the port before run-time wires or settings.
    if (n.type === "endpoint") {
      const fields = { mode: inspectionHint(n.fields.mode) };
      if (Object.hasOwn(n.fields, "url")) fields.url = inspectionHint(n.fields.url);
      ports = [endpointOutPort({ fields })];
    }
    if (n.type === "render3d" && fieldValue(n, "mode") === "video") ports = [ports[1], ports[0]];
    return { key, nodeId: n.id, type: n.type, ports };
  });
}

/* ============================== SETTINGS ============================== */

// A director writes the entire plan. A choice of paths supplies just the path.
// Saved plans, editable texts and other choices can supply only part of a plan.
function suppliesPath(source) {
  if (source.type === "motiondirector") return true;
  if (source.type !== "choice") return false;
  const options = choiceOptions(source.fields);
  return options.length > 0 && options.every((text) => /^(drift|orbit|figure8|bounce|still)$/i.test(text));
}

/**
 * Derive overridable settings: SETTING_SPECS fields that aren't wired.
 * @returns [{ key, nodeId, field, kind, label, def, options?, open?, min?, max?, when?, title, locked? }]
 */
export function deriveSettings(graph) {
  const out = [];
  const wires = wireIndex(graph);
  // A second picture takes the place of the end word. An optional upload may be left empty.
  const fixedEnds = new Set(), planWriters = new Map(), fixedPalettes = new Set(), otherPlans = new Set();
  for (const source of graph.nodes) {
    for (const { from, to } of wires.outgoing(source.id).links) {
      if (to.port === "image2" && !(source.type === "upload" && optionalNode(source))) fixedEnds.add(to.node);
      if (to.port === "image" && !(source.type === "upload" && optionalNode(source))) fixedPalettes.add(to.node);
      if (to.port !== "plan") continue;
      if (from.port !== "plan") otherPlans.add(to.node);
      if (!planWriters.has(to.node)) planWriters.set(to.node, []);
      planWriters.get(to.node).push(source);
    }
  }
  for (const n of graph.nodes) {
    if (n.unknown) continue;
    let specs = SETTING_SPECS[n.type];
    if (!specs) continue;
    const isSet = (field) => hasSavedValue(n.fields[field]);
    if (n.type === "vedit") {
      // A saved graph may spell the same time as keyframe, keyframe0 and keyframe1.
      const times = new Map();
      for (const port of keyframePorts(wires.ports(n.id))) {
        const item = keyframeSetting(port);
        times.set(item.f, item);
      }
      specs = [...specs, ...times.values()];
    }
    if (n.type === "mixaudio") specs = [...specs, ...soundPorts(wires.ports(n.id)).flatMap(mixSettings)];
    if (n.type === "composite") {
      const slots = new Set(wires.ports(n.id).filter(p => EDIT_IMG_RE.test(p)).map(p => portIdx(p) || 1));
      const overlays = [...slots].sort((a, b) => a - b).slice(1);
      const layers = [];
      for (const slot of overlays) {
        const prefix = "Image " + slot + " · ";
        for (const s of specs.filter(s => s.when)) {
          const f = s.f + slot;
          if (n.fields[f] == null && (overlays.length === 1 || wires.fed(n.id, s.f))) continue;
          layers.push({ ...s, f, label: prefix + s.label, def: isSet(s.f) ? n.fields[s.f] : s.def });
        }
        if (overlays.length > 1) layers.push({ f: "z" + slot, label: prefix + "Stack order", kind: "number",
          def: String(slot - 1), when: ["layout", "layer"] });
      }
      specs = [...specs, ...layers];
    }
    const preset = n.type === "slice-3d" && fieldValue(n, "preset") === "character" ? CHARACTER_SLICE_DEFAULTS
      : n.type === "transitionimage" && n.fields.effect === "inktransition" ? INK_DEFAULTS : {};
    const asset = ASSET_STEPS.includes(n.type);
    const fullDesign = asset && !otherPlans.has(n.id) && planWriters.get(n.id)?.every((source) =>
      source.type === "artdirector" || ASSET_STEPS.includes(source.type));
    if (fullDesign) continue;
    const writers = n.type === "animate2d" && planWriters.get(n.id);
    for (const s of specs) {
      if (wires.fed(n.id, s.f)) continue; // wired knob is decided upstream
      if (asset && s.f === "color" && fixedPalettes.has(n.id)) continue;
      if (s.needs && !wires.fed(n.id, s.needs)) continue;
      if (writers && s.f === "path" && writers.every(suppliesPath)) continue;
      if (writers && (s.f === "size" || s.f === "travel") && writers.every((source) => source.type === "motiondirector")) continue;
      if (n.type === "transitionimage" && s.f === "word" && fixedEnds.has(n.id)) continue;
      if ((s.onlySet && !isSet(s.f)) || s.unlessSet?.every((field) => isSet(field) || wires.fed(n.id, field))) continue;
      const cur = n.fields[s.f];
      const hasValue = (n.type === "motiondirector" || n.type === "artdirector") && s.f === "target" ? cur !== undefined : hasSavedValue(cur);
      const fallback = s.kind === "number" && preset[s.f] != null ? String(preset[s.f]) : preset[s.f] ?? s.def;
      // vframes frames is shape-affecting — never offer a floor below the highest wired frameK
      const min = (n.type === "vframes" && s.f === "frames")
        ? Math.max(s.min || 1, wiredFramesFloor(wires.outgoing(n.id), n.id))
        : s.min;
      out.push({
        key: `${n.id}.${s.f}`, nodeId: n.id, field: s.f, kind: s.kind, label: s.label,
        def: hasValue ? cur : fallback,
        ...(s.options ? { options: [...s.options] } : {}),
        ...(s.open ? { open: true } : {}),
        ...(min != null ? { min } : {}),
        ...(s.max != null ? { max: s.max } : {}),
        ...(s.when && !(s.always && wires.fed(n.id, s.always)) ? { when: [...s.when] } : {}),
        title: displayName(n),
        ...(lockedNode(n) ? { locked: true } : {}), // listed for reading; run() refuses to override it
      });
    }
    if (n.type === "image" && n.fields && n.fields.model === "custom-civitai") {
      out.push({ key: `${n.id}.customCivitaiAir`, nodeId: n.id, field: "customCivitaiAir", kind: "text", label: "CivitAI model",
        def: n.fields.customCivitaiAir || "", title: displayName(n), ...(lockedNode(n) ? { locked: true } : {}) });
    }
  }
  return out;
}

/** Everything resolveSettingKey looks up, built once so that many keys cost one pass over the graph. */
export function settingLookup(graph, settings) {
  const titles = new Map(graph.nodes.map((n) => [n.id, displayName(n).toLowerCase()]));
  return {
    byKey: groupBy(settings, (s) => s.key.toLowerCase()),
    byTitle: groupBy(settings, (s) => `${titles.get(s.nodeId)}.${s.field.toLowerCase()}`),
    byField: groupBy(settings, (s) => s.field.toLowerCase(), (s) => s.label.toLowerCase()),
    wiredTo: groupBy(graph.links.map(({ to }) => to), (to) => `${to.node}.${to.port}`.toLowerCase()),
    wiredTitles: new Set(graph.links.map(({ to }) => `${titles.get(to.node)}.${to.port.toLowerCase()}`)),
  };
}

/**
 * Resolve a settings key: "nodeId.field" → "customName.field" / "Title.field" → bare field/label if unique.
 * Refuses wired fields with a clear error. Resolving many names: pass one `lookup` from settingLookup.
 */
export function resolveSettingKey(graph, settings, userKey, lookup = settingLookup(graph, settings)) {
  const spelling = String(userKey).trim();
  const norm = spelling.toLowerCase();
  const found = (group) => group.get(norm) || [];
  const several = (keys) => ambiguousName(`setting "${userKey}" is ambiguous — matches ${keys.join(", ")}`);
  const dot = spelling.lastIndexOf(".");
  if (dot >= 0) {
    const head = spelling.slice(0, dot), field = norm.slice(dot + 1);
    const wired = (nodeId) => new NanoodleError(`setting "${userKey}": that field is wired from another node and can't be overridden${nodeId == null ? "" : ` (node ${nodeId})`}`, { code: "wired", nodeId });
    // A wire reserves the canonical address even when the settings list omits it.
    const canonical = new Map(found(lookup.byKey).map((s) => [s.nodeId, s]));
    for (const to of found(lookup.wiredTo)) canonical.set(to.node, null);

    const addressed = canonical.has(head) ? [head] : [...canonical.keys()];
    if (addressed.length === 1) {
      const spec = canonical.get(addressed[0]);
      if (spec) return spec;
      throw wired(addressed[0]);
    }
    if (addressed.length > 1) throw several(addressed.map((id) => canonical.get(id)?.key ?? `${id}.${field} (wired)`));

    const titled = found(lookup.byTitle);
    if (titled.length === 1) return titled[0];
    if (titled.length > 1) throw several(titled.map((s) => s.key));
    if (lookup.wiredTitles.has(norm)) throw wired();
  }

  const byField = found(lookup.byField);
  if (byField.length === 1) return byField[0];
  if (byField.length > 1) throw several(byField.map((s) => s.key));

  const avail = settings.map((s) => s.key).join(", ") || "(none)";
  throw new NanoodleError(`unknown setting "${userKey}" — available settings: ${avail}`, { code: "unknown-setting" });
}
