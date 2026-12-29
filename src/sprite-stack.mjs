import { breather } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { viewPlan, softwareView, flag, turntablePlan, slicePlan, startYaw } from "./sprite-projection.mjs";
import { encodePngRgba } from "./image-ops.mjs";
import { encodeSpriteMp4 } from "./sprite-video.mjs";
import { bytesToDataUrl, mediaBytes } from "./media.mjs";
import { meshFormat, openMesh } from "./mesh-file.mjs";
import { gaussianModel, trianglePoses } from "./sprite-model.mjs";
import { expandModelBounds, slicePixels } from "./sprite-slices.mjs";
import { readStackApng, writeStackApng } from "./sprite-sequence.mjs";
import { collectPoses, poseReader } from "./sprite-poses.mjs";
import { decodePngPixels } from "./png-decoder.mjs";

function canvas(width, height) {
  if (typeof document === "undefined") throw new Error("Sprite stacking requires a browser with Canvas 2D.");
  const el = document.createElement("canvas");
  el.width = width;
  el.height = height;
  return el;
}
async function bitmap(blob) {
  if (typeof createImageBitmap === "function") return createImageBitmap(blob);
  const url = URL.createObjectURL(blob),
    img = new Image();
  try {
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}
async function imagePixels(blob) {
  const img = await bitmap(blob);
  try {
    const ctx = canvas(img.width, img.height).getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    return ctx.getImageData(0, 0, img.width, img.height);
  } finally {
    img.close?.();
  }
}
/** The bytes of a wired file. For a 3D file, openMesh looks itself whether it is one. */
const readMedia = (value, ctx, noPage) => mediaBytes(String(value), { fetch: ctx?.fetch, signal: ctx?.signal, noPage });
const readPicture = (value, ctx) => readMedia(value, ctx, true);
function png(el) {
  const result = el.toDataURL("image/png");
  if (!result.startsWith("data:image/png")) throw new Error("The atlas exceeds this browser’s canvas limit.");
  return result;
}

function stackView(sheet, fields) {
  const { tile, layers, scale, rise, squash, w, h } = viewPlan(sheet, fields);
  const el = canvas(w, h),
    ctx = el.getContext("2d", { willReadFrequently: flag(fields.turntable, false) });
  function draw(yaw) {
    ctx.resetTransform();
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = false;
    const a = (yaw * Math.PI) / 180,
      c = Math.cos(a) * scale,
      s = Math.sin(a) * scale;
    for (let l = 0; l < layers; l++) {
      ctx.setTransform(c, s * squash, -s, c * squash, w / 2, h / 2 + ((layers - 1) / 2 - l) * rise * scale);
      ctx.drawImage(sheet, l * tile, 0, tile, tile, -tile / 2, -tile / 2, tile, tile);
    }
    ctx.resetTransform();
  }
  return { el, ctx, draw };
}

async function frameUrl(frame) {
  return bytesToDataUrl(await encodePngRgba(frame.width, frame.height, frame.data), "image/png");
}

async function encodeViews(count, duration, drawFrame, signal) {
  const check = breather(signal);
  async function* frames() {
    for (let i = 0; i < count; i++) {
      await check();
      yield drawFrame(i);
    }
  }
  return bytesToDataUrl(await encodeSpriteMp4(frames(), duration), "video/mp4");
}

function encodeTurntable(draw, fields, signal) {
  const { duration, from, to, count } = turntablePlan(fields);
  return encodeViews(count, duration, (i) => draw(from + ((to - from) * i) / (count - 1)), signal);
}

export async function slice3d(node, inp, ctx) {
  const fields = node.fields || {};
  const { size, layers, palette, frames } = slicePlan(fields);
  const clip = fields.clip ?? "";
  const headless = typeof document === "undefined";
  const pixels = headless
    ? (await import("./sprite-image.mjs")).decodeSpriteBytes
    : (raw, mime) => imagePixels(new Blob([raw], { type: mime }));
  const poses = await openMesh(inp.model, ["glb", "gltf", "ply"], (url) => readMedia(url, ctx), async (bytes) => {
    if (meshFormat(bytes) !== "ply") return trianglePoses(bytes, pixels, { clip, frames });
    if (frames > 1 || clip)
      throw new NanoodleError("Gaussian PLY has no animation clips. Clear clip and set frames to 1 for a static sheet.", { code: "invalid-setting" });
    const model = gaussianModel(bytes);
    return { pose: () => model };
  });
  const check = breather(ctx?.signal);
  const firstModel = poses.pose(0);
  const bounds = expandModelBounds(firstModel);
  for (let i = 1; i < frames; i++) {
    await check();
    expandModelBounds(poses.pose(i), bounds);
  }
  const supplied = palette && inp.paletteImage ? await pixels(await readPicture(inp.paletteImage, ctx)) : null;
  const options = { size, layers, axis: fields.upAxis || "auto", outline: flag(fields.outline, true), palette };
  await check();
  const first = slicePixels(firstModel, options, supplied, bounds);
  const sheet = { width: first.width, height: first.height, data: first.rgba };
  if (frames > 1) {
    const pending = collectPoses(ctx);
    async function* pngFrames() {
      pending?.add(first.rgba);
      yield encodePngRgba(first.width, first.height, first.rgba);
      for (let i = 1; i < frames; i++) {
        await check();
        const frame = slicePixels(poses.pose(i), options, supplied, bounds);
        pending?.add(frame.rgba);
        yield encodePngRgba(frame.width, frame.height, frame.rgba);
      }
    }
    const animation = poses.animation;
    const encoded = await writeStackApng(frames, animation.duration / frames, pngFrames(), animation.loop);
    const url = bytesToDataUrl(encoded, "image/png");
    const image = await frameUrl(softwareView(sheet, {})(35));
    pending?.save(url);
    return {
      sheet: url,
      image,
      layout: JSON.stringify({ ...first.layout, animation }),
    };
  }
  if (headless) {
    return {
      sheet: await frameUrl(sheet),
      layout: JSON.stringify(first.layout),
      image: await frameUrl(softwareView(sheet, {})(35)),
    };
  }
  const el = canvas(size * layers, size);
  el.getContext("2d").putImageData(new ImageData(first.rgba, first.width, first.height), 0, 0);
  const view = stackView(el, {});
  view.draw(35);
  return { sheet: png(el), layout: JSON.stringify(first.layout), image: png(view.el) };
}

// Keep only the current decoded atlas. Long gait loops can reuse one pose for
// several output frames, or skip poses when the turntable fps is lower.
async function renderSequence(sequence, fields, yaw, signal, readPose) {
  let previous = -1, draw;
  async function pose(index, angle) {
    if (previous !== index) {
      const data = readPose ? readPose(index) :
        (await decodePngPixels(sequence.png(index), { maxDim: 128, allowSpriteStrip: true })).rgba;
      draw = softwareView({ width: sequence.width, height: sequence.height, data }, fields);
      previous = index;
    }
    return draw(angle);
  }
  const first = await pose(0, yaw);
  const image = await frameUrl(first);
  if (!flag(fields.turntable, false)) {
    const video = await encodeViews(sequence.length, sequence.duration, i => i === 0 ? first : pose(i, yaw), signal);
    return { image, video };
  }
  const { duration, from, to, count } = turntablePlan(fields);
  const video = await encodeViews(count, duration, i => {
    const time = i * duration / count;
    const at = Math.floor(time * sequence.length / sequence.duration);
    const index = sequence.loop ? at % sequence.length : Math.min(at, sequence.length - 1);
    return pose(index, from + (to - from) * i / (count - 1));
  }, signal);
  return { image, video };
}

export async function renderSpriteStack(node, inp, ctx) {
  const fields = node.fields || {},
    bytes = await readPicture(inp.sheet, ctx);
  const yaw = startYaw(fields);
  const sequence = readStackApng(bytes);
  if (sequence) return renderSequence(sequence, fields, yaw, ctx?.signal, poseReader(ctx, inp.sheet, sequence));
  if (typeof document === "undefined") {
    const { decodeSpriteBytes } = await import("./sprite-image.mjs");
    const sheet = await decodeSpriteBytes(bytes);
    const draw = softwareView(sheet, fields);
    const image = await frameUrl(draw(yaw));
    if (!flag(fields.turntable, false)) return { image };
    return { image, video: await encodeTurntable(draw, fields, ctx?.signal) };
  }
  const sheet = await bitmap(new Blob([bytes]));
  try {
    const view = stackView(sheet, fields);
    view.draw(yaw);
    const image = png(view.el);
    if (!flag(fields.turntable, false)) return { image };
    const draw = (angle) => {
      view.draw(angle);
      return view.ctx.getImageData(0, 0, view.el.width, view.el.height);
    };
    return { image, video: await encodeTurntable(draw, fields, ctx?.signal) };
  } finally {
    sheet.close?.();
  }
}
