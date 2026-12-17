import { model3dInputMods } from "./catalog.mjs";
import { NanoodleError } from "./errors.mjs";
import { NODE_TYPES, displayName, lockedNode, optionalNode, topoSort, wiredFramesFloor, MAX_FRAMES } from "./graph.mjs";
import { endpointOutPort } from "./endpoint.mjs";
import { CHARACTER_SLICE_DEFAULTS } from "./sprite-slices.mjs";
import { INPUT_SPECS, SETTING_SPECS } from "./io-specs.mjs";

export { INPUT_SPECS, SETTING_SPECS };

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
    hasOutgoing: (id) => from.has(id),
    /** The graph restricted to wires leaving `id`, for wiredFramesFloor. */
    outgoing: (id) => ({ links: from.get(id) || [] }),
  };
}

/* ============================== INPUTS ============================== */

export const MEDIA_INPUT_KINDS = new Set(["image", "audio", "video", "model3d", "inpaint"]);

/**
 * Derive the workflow's user inputs: INPUT_SPECS fields not fed by a wire, plus the
 * inpaint / choice special cases. Each entry gets a unique friendly `key`.
 * @returns [{ key, nodeId, field, kind, label, optional, def, options?, title }]
 */
export function deriveInputs(graph, catalog = null) {
  const { fed } = wireIndex(graph);
  const entries = [];
  const mk = (n, field, label, kind, optional, specDef) => {
    const cur = n.fields[field];
    return {
      nodeId: n.id, field, label, kind, optional: !!optional || optionalNode(n),
      def: cur != null && String(cur) !== "" ? cur : specDef,
      title: displayName(n), _node: n,
    };
  };
  for (const n of graph.nodes) {
    if (n.unknown) continue;
    // fields.locked: the node's fields are fixed by the graph — never surfaced as inputs,
    // so runs use the stored values.
    if (lockedNode(n)) continue;
    if (n.type === "model3d") {
      const mods = model3dInputMods(catalog, n.fields.model);
      if (mods.image && !fed(n.id, "image") && (mods.mesh || !mods.text || catalog || n.fields.image)) {
        entries.push(mk(n, "image", "Image", "image", mods.text || mods.mesh));
      }
      if (mods.text && !fed(n.id, "prompt")) entries.push(mk(n, "prompt", "Prompt", "textarea", mods.image));
      continue;
    }
    if (n.type === "inpaint") {
      if (!fed(n.id, "prompt")) entries.push(mk(n, "prompt", "What to paint in", "textarea", false));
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
      const options = String(n.fields.options || "").split("\n").map((s) => s.trim()).filter(Boolean);
      const e = { ...mk(n, "selected", "Choice", "choice", false), options };
      // The play page renders this input as a <select>, which always holds a value: an unset or
      // stale `selected` shows (and submits) the FIRST option — mirror that here, matching the
      // choice runner's own fallback, instead of tripping the upfront required-input check.
      if (e.def == null || !options.includes(String(e.def))) e.def = options[0];
      entries.push(e);
      continue;
    }
    const specs = INPUT_SPECS[n.type];
    if (!specs) continue;
    for (const s of specs) {
      if (fed(n.id, s.f)) continue;
      const optional = s.optional || (n.type === "endpoint" && s.f === "prompt" && fed(n.id, "text"));
      entries.push(mk(n, s.f, s.label, s.kind, optional, s.def));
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
    const custom = (e._node.name || "").trim();
    const names = (required.length === 1 && required[0] === e) ||
                  (required.length === 0 && nodeEntries.length === 1);
    e.key = allocate(custom && names ? custom : e.label, e);
  }
  for (const e of entries) delete e._node;
  return entries;
}

function ambiguous(userKey, candidates) {
  return new NanoodleError(
    `input "${userKey}" is ambiguous — matches ${candidates.map((c) => `${c.nodeId}.${c.field} ("${c.key}")`).join(", ")}; ` +
    "use the nodeId.field form to disambiguate");
}

/**
 * Resolve a user-supplied input name to a derived input entry (case-insensitive, trimmed).
 * Order: derived key → nodeId.field / bare nodeId → node custom name → label/field if unique.
 */
export function resolveInputKey(graph, inputs, userKey) {
  const spelling = String(userKey).trim();
  const norm = spelling.toLowerCase();
  const byKey = inputs.filter((i) => i.key.toLowerCase() === norm);
  if (byKey.length === 1) return byKey[0];

  const dot = spelling.lastIndexOf(".");
  if (dot > 0) {
    const head = spelling.slice(0, dot);
    const field = spelling.slice(dot + 1).toLowerCase();
    const canonical = new Map(inputs.filter(i => `${i.nodeId}.${i.field}`.trim().toLowerCase() === norm)
      .map(i => [i.nodeId, i]));
    for (const { to } of graph.links) {
      if (to.node != null && `${to.node}.${to.port}`.trim().toLowerCase() === norm) {
        canonical.set(to.node, null);
      }
    }
    const addressed = canonical.has(head) ? [head] : [...canonical.keys()];
    if (addressed.length === 1) {
      const input = canonical.get(addressed[0]);
      if (input) return input;
      throw new NanoodleError(`"${userKey}" is wired from another node in this workflow and can't be supplied as an input`);
    }
    if (addressed.length > 1) {
      const keys = addressed.map(id => {
        const input = canonical.get(id);
        return input ? `${id}.${input.field}` : `${id}.${field} (wired)`;
      });
      throw new NanoodleError(`input "${userKey}" is ambiguous — matches ${keys.join(", ")}`);
    }
  }
  const byNode = inputs.filter(i => i.nodeId.trim().toLowerCase() === norm);
  const exact = byNode.filter(i => i.nodeId === spelling);
  const addressed = exact.length ? exact : byNode;
  if (addressed.length === 1) return addressed[0];
  if (addressed.length > 1) throw ambiguous(userKey, addressed);

  const named = graph.nodes.filter((n) => (n.name || "").trim().toLowerCase() === norm);
  if (named.length) {
    const cand = inputs.filter((i) => named.some((n) => n.id === i.nodeId));
    if (cand.length === 1) return cand[0];
    if (cand.length > 1) throw ambiguous(userKey, cand);
  }

  const byLabel = inputs.filter((i) => i.label.toLowerCase() === norm || i.field.toLowerCase() === norm);
  if (byLabel.length === 1) return byLabel[0];
  if (byLabel.length > 1) throw ambiguous(userKey, byLabel);

  const avail = inputs.map((i) => `"${i.key}"`).join(", ") || "(none)";
  throw new NanoodleError(`unknown input "${userKey}" — available inputs: ${avail}`);
}

/* ============================== OUTPUTS ============================== */

/**
 * Output nodes = nodes with outputs and no outgoing link (sinks).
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
    const t = NODE_TYPES[n.type];
    if (!t.outputs || !t.outputs.length) return false;
    return !wires.hasOutgoing(n.id);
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
    const t = NODE_TYPES[n.type];
    let ports = t.outputs.map((p) => ({ ...p }));
    // vframes grows frame1..frameN from max(fields.frames, wired floor) (mirrors browser)
    if (n.type === "vframes") {
      const authored = Math.max(1, Math.min(MAX_FRAMES, parseInt(n.fields && n.fields.frames, 10) || 1));
      const count = Math.max(authored, wiredFramesFloor(wires.outgoing(n.id), n.id));
      ports = [];
      for (let i = 1; i <= count; i++) ports.push({ name: "frame" + i, type: "image" });
    }
    // The authored endpoint route predicts the port before run-time wires or settings.
    if (n.type === "endpoint") ports = [endpointOutPort(n)];
    if (n.type === "render3d" && n.fields?.mode === "video") ports = [ports[1], ports[0]];
    return { key, nodeId: n.id, type: n.type, ports };
  });
}

/* ============================== SETTINGS ============================== */

/**
 * Derive overridable settings: SETTING_SPECS fields that aren't wired.
 * @returns [{ key, nodeId, field, kind, label, def, options?, title }]
 */
export function deriveSettings(graph) {
  const out = [];
  const wires = wireIndex(graph);
  for (const n of graph.nodes) {
    if (n.unknown) continue;
    const specs = SETTING_SPECS[n.type];
    if (!specs) continue;
    const preset = n.type === "slice-3d" && n.fields.preset === "character" ? CHARACTER_SLICE_DEFAULTS : {};
    for (const s of specs) {
      if (wires.fed(n.id, s.f)) continue; // wired knob is decided upstream
      const cur = n.fields[s.f];
      const fallback = s.kind === "number" && preset[s.f] != null ? String(preset[s.f]) : preset[s.f] ?? s.def;
      // vframes frames is shape-affecting — never offer a floor below the highest wired frameK
      const min = (n.type === "vframes" && s.f === "frames")
        ? Math.max(s.min || 1, wiredFramesFloor(wires.outgoing(n.id), n.id))
        : s.min;
      out.push({
        key: `${n.id}.${s.f}`, nodeId: n.id, field: s.f, kind: s.kind, label: s.label,
        def: cur != null && String(cur) !== "" ? cur : fallback,
        ...(s.options ? { options: [...s.options] } : {}),
        ...(s.open ? { open: true } : {}),
        ...(min != null ? { min } : {}),
        ...(s.max != null ? { max: s.max } : {}),
        title: displayName(n),
      });
    }
    if (n.type === "image" && n.fields && n.fields.model === "custom-civitai") {
      out.push({ key: `${n.id}.customCivitaiAir`, nodeId: n.id, field: "customCivitaiAir", kind: "text", label: "CivitAI model", def: n.fields.customCivitaiAir || "", title: displayName(n) });
    }
  }
  return out;
}

/**
 * Resolve a settings key: "nodeId.field" → "customName.field" / "Title.field" → bare field/label if unique.
 * Refuses wired fields with a clear error.
 */
export function resolveSettingKey(graph, settings, userKey) {
  const spelling = String(userKey).trim();
  const norm = spelling.toLowerCase();
  const dot = spelling.lastIndexOf(".");
  if (dot >= 0) {
    const spelledHead = spelling.slice(0, dot);
    const head = spelledHead.toLowerCase(), field = spelling.slice(dot + 1).toLowerCase();
    const wiredError = `setting "${userKey}": that field is wired from another node and can't be overridden`;
    const canonical = new Map(settings.filter((s) => s.key.toLowerCase() === norm).map((s) => [s.nodeId, s]));
    const wired = new Set();
    for (const { to } of graph.links) {
      if (to.port.toLowerCase() !== field) continue;
      wired.add(to.node);
      // A wire reserves the canonical address even when the settings list omits it.
      if (`${to.node}.${to.port}`.toLowerCase() === norm) canonical.set(to.node, null);
    }

    const addressed = canonical.has(spelledHead) ? [spelledHead] : [...canonical.keys()];
    if (addressed.length === 1) {
      const spec = canonical.get(addressed[0]);
      if (spec) return spec;
      throw new NanoodleError(wiredError);
    }
    if (addressed.length > 1) {
      const keys = addressed.map((id) => canonical.get(id)?.key ?? `${id}.${field} (wired)`);
      throw new NanoodleError(`setting "${userKey}" is ambiguous — matches ${keys.join(", ")}`);
    }

    const nodes = graph.nodes.filter((n) => displayName(n).toLowerCase() === head);
    const cand = settings.filter((s) => nodes.some((n) => n.id === s.nodeId) && s.field.toLowerCase() === field);
    if (cand.length === 1) return cand[0];
    if (cand.length > 1) {
      throw new NanoodleError(`setting "${userKey}" is ambiguous — matches ${cand.map((c) => c.key).join(", ")}`);
    }
    if (nodes.some((n) => wired.has(n.id))) throw new NanoodleError(wiredError);
  }

  const byField = settings.filter((s) => s.field.toLowerCase() === norm || s.label.toLowerCase() === norm);
  if (byField.length === 1) return byField[0];
  if (byField.length > 1) {
    throw new NanoodleError(`setting "${userKey}" is ambiguous — matches ${byField.map((c) => c.key).join(", ")}`);
  }

  const avail = settings.map((s) => s.key).join(", ") || "(none)";
  throw new NanoodleError(`unknown setting "${userKey}" — available settings: ${avail}`);
}
