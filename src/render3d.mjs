/**
 * render3d — local 3D rendering node support (Edge Styles S2).
 *
 * ONE scene implementation (render3d-assets/scene.html, three.js) renders a
 * GLB with the node's fields: camera azimuth/elevation/distance, a clip
 * plane (slice-3D), explode over the GLB's scene-graph parts, part
 * isolation, animation-clip stepping, turntable. In the browser app the
 * same module runs in-page; headless, chromium.mjs opens it in a local
 * Chromium (SwiftShader). Video mode assembles frames with ffmpeg (the
 * local-media heavy fallback, same as combine).
 */
import { withChromium } from "./chromium.mjs";
import { throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { unpackGlb } from "./gltf-scene.mjs";
import { ffmpeg, h264Args, readOutput, withTemp, writeInput } from "./ffmpeg.mjs";
import { mediaBytes, sniffMime } from "./media.mjs";
import { openMesh } from "./mesh-file.mjs";
import { render3dPlan } from "./render3d-plan.mjs";

export { render3dSceneFields } from "./render3d-plan.mjs";

const SCENE = { assets: new URL("./render3d-assets/", import.meta.url), page: "scene.html", api: "__render3d" };
const MAX_MODEL_BYTES = 64 * 1024 * 1024;

function checkModelAssets(bytes) {
  let model;
  try {
    model = sniffMime(bytes) === "model/gltf-binary"
      ? unpackGlb(bytes).json
      : JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    // Let the scene loader report invalid models.
    return;
  }
  for (const assets of [model?.buffers, model?.images]) {
    if (Array.isArray(assets) && assets.some(asset => typeof asset?.uri === "string" && !/^data:/i.test(asset.uri))) {
      throw new NanoodleError("render3d needs a self-contained model without external assets");
    }
  }
}

async function renderFrame(evaluate, sceneFields) {
  await evaluate(`window.__render3d.apply(${JSON.stringify(sceneFields)})`);
  const dataUrl = await evaluate(`document.getElementById("c").toDataURL("image/png")`);
  return Buffer.from(String(dataUrl).split(",")[1], "base64");
}

/**
 * Render a model. fields.mode "image" (default) → { image } PNG data URL.
 * fields.mode "video" → { video } MP4 data URL: frames sweep the turntable
 * (fields.turntable degrees, default 360) or the named clip's timeline,
 * at fields.fps over fields.duration seconds rounded to whole frames.
 * The requested duration must fit at least one frame at that frame rate.
 */
export async function render3dMedia(modelUrl, fields = {}, { fetch: fetchFn, signal, onProgress } = {}) {
  if (!modelUrl) throw new NanoodleError("render3d: no model input", { code: "missing-input" });
  const plan = render3dPlan(fields);
  const { scene } = plan;
  return withChromium("render3d", signal, async ({ signal: renderSignal, open }) => {
    const evaluate = await openMesh(modelUrl, ["glb", "gltf"],
      (url) => mediaBytes(url, { fetch: fetchFn, signal: renderSignal, what: "render3d model", maxBytes: MAX_MODEL_BYTES }),
      (bytes) => {
        throwIfAborted(renderSignal);
        checkModelAssets(bytes);
        return open({ ...SCENE, files: new Map([["/model.glb", { type: "model/gltf-binary", bytes }]]) });
      });
    if (plan.mode === "image") {
      const png = await renderFrame(evaluate, scene);
      return { image: "data:image/png;base64," + png.toString("base64") };
    }
    const { frames, fps, duration, turntable, clipSweep } = plan;
    return withTemp(async (dir) => {
      for (let i = 0; i < frames; i++) {
        throwIfAborted(renderSignal);
        const t = frames === 1 ? 0 : i / (frames - 1);
        const f = { ...scene };
        if (turntable) f.azimuth = scene.azimuth + turntable * t;
        f.animTime = duration * t;
        f.cycleTime = duration * i / frames;
        if (clipSweep) f.clipPos = 1.05 - 2.1 * t;
        if (onProgress && (i === 0 || i === frames - 1)) onProgress(`rendering frame ${i + 1}/${frames}…`);
        await writeInput(dir, `frame-${String(i).padStart(3, "0")}`, await renderFrame(evaluate, f));
      }
      const out = `${dir}/out.mp4`;
      const encoder = await h264Args({ crf: 20, width: scene.width, height: scene.height, fps }, { signal: renderSignal });
      await ffmpeg(["-framerate", String(fps), "-i", `${dir}/frame-%03d.png`, ...encoder, "-pix_fmt", "yuv420p", out],
        { signal: renderSignal });
      return { video: "data:video/mp4;base64," + (await readOutput(out)).toString("base64") };
    });
  });
}
