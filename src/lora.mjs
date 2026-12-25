/**
 * LoRA style adapters for image and video models. The provider pulls the file itself from
 * HuggingFace or any direct .safetensors link. Links it cannot open are refused with guidance
 * before the paid call, instead of buying a charged 422.
 */
import { modelId } from "./catalog.mjs";
import { NanoodleError } from "./errors.mjs";
import { IMAGE_LORA_RE, IMAGE_NO_LORA_RE, LORA_FAMILIES, LORA_SLOTS } from "./model-rules.mjs";
import { jsNumber } from "./values.mjs";

const IMAGE_STEPS = new Set(["image", "edit", "inpaint"]), VIDEO_STEPS = new Set(["tvideo", "ivideo", "vedit"]);

const refuse = (message) => { throw new NanoodleError(message, { code: "invalid-setting" }); };

function normalizeLoraUrl(u) {
  if (/\b(civitai\.com|civitai\.red|civit\.ai)\b/i.test(u)) {
    refuse("CivitAI links can't be fetched directly — download the .safetensors and re-host it (e.g. on HuggingFace), then paste that URL.");
  }
  if (/(^|\/\/|\.)huggingface\.co\//i.test(u)) {
    const direct = u.replace("/blob/", "/resolve/");
    if (!/\/resolve\/.+\.safetensors(\?|$)/i.test(direct)) {
      refuse("Link the .safetensors file on HuggingFace: open it and use Copy download link (…/resolve/main/your-lora.safetensors).");
    }
    return direct;
  }
  if (/^[\w.-]+\/[\w.-]+$/.test(u)) {
    refuse("That looks like a HuggingFace repo id — open the .safetensors file and copy its download link (…/resolve/main/your-lora.safetensors).");
  }
  if (!/^https?:\/\//i.test(u)) {
    refuse("LoRA must be a direct https URL to a .safetensors file (HuggingFace or any host).");
  }
  return u;
}

function loraFamily(model) {
  const id = model.toLowerCase();
  return LORA_FAMILIES.find(([words]) => words.every((word) => id.includes(word)))?.[1] ?? null;
}

/** The adapters a step names, without blank rows. */
function nodeLoras(f) {
  // Older graphs have one adapter in two fields.
  const rows = Array.isArray(f.loras) ? f.loras : [{ url: f.loraUrl, strength: f.loraStrength }];
  return rows.map((row) => ({ url: String(row?.url ?? "").trim(), scale: jsNumber(row?.strength) ?? 1 })).filter((row) => row.url);
}

/** Do the step's LoRAs go out? The catalog row of a video model lists them. The rows of image models never do, so there the id decides. */
export function takesLora(n, row) {
  const model = modelId(n);
  if (!loraFamily(model)) return false;
  if (!VIDEO_STEPS.has(n.type)) return IMAGE_STEPS.has(n.type) && IMAGE_LORA_RE.test(model) && !IMAGE_NO_LORA_RE.test(model);
  const params = row?.supported_parameters && (row.supported_parameters.parameters ?? row.supported_parameters);
  return !params || Object.keys(params).some((key) => /^lora_url/i.test(key));
}

/** The LoRA keys of a step's request: {} when it names none or its model takes none. */
export function loraParams(n, row) {
  if (!takesLora(n, row)) return {};
  const family = loraFamily(modelId(n));
  const slots = LORA_SLOTS[family];
  const items = nodeLoras(n.fields).slice(0, slots ?? 1).map(({ url, scale }) => ({ url: normalizeLoraUrl(url), scale }));
  if (!items.length) return {};
  if (slots) return Object.fromEntries(items.flatMap(({ url, scale }, i) => [[`lora_url_${i + 1}`, url], [`lora_scale_${i + 1}`, scale]]));
  const [{ url, scale }] = items;
  return family === "pimage" ? { lora_weights: url, lora_scale: scale } : { lora_url: url, lora_strength: scale };
}
