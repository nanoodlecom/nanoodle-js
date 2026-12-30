import { GAME_CSP } from "../game-kit.mjs";
import { stageKitSource } from "../stage-kit.mjs";

function portrait() {
  const preview = async ({ survey, front = "+Z", poses }) => {
    const k = window.kit3d,
      model = k.model(window.art.model);
    await Promise.all([...new Set(model.parts.map((p) => p.look.picture).filter(Boolean))].map((p) => p.decode()));
    const angles = { "+Z": 0, "+X": Math.PI / 2, "-Z": Math.PI, "-X": -Math.PI / 2 };
    const center = model.min.map((x, i) => x + 0.5 * model.size[i]);
    const cells = survey ? Object.keys(angles).map((label) => ({ label })) : poses;
    const side = survey ? 360 : 294;
    const grid = document.createElement("canvas"),
      columns = survey ? 2 : Math.min(4, cells.length);
    grid.width = side * columns;
    grid.height = (side + 32) * Math.ceil(cells.length / columns);
    const pen = grid.getContext("2d");
    pen.fillStyle = "#171d36";
    pen.fillRect(0, 0, grid.width, grid.height);
    pen.font = "bold 16px system-ui";
    pen.fillStyle = "#fff";
    const v = k.view(survey ? side : 768, survey ? side : 768);
    let image;
    try {
      for (let i = 0; i < cells.length; i++) {
        const { label, face, clip, time } = cells[i];
        const t = angles[survey ? label : front],
          left = (i % columns) * side,
          top = Math.floor(i / columns) * (side + 32);
        const size = 1.09 * Math.max(model.size[1], model.size[Math.abs(Math.cos(t)) > 0.5 ? 0 : 2]);
        const range = 2 * Math.max(...model.size);
        const canvas = v.draw({
          eye: [center[0] + range * Math.sin(t), center[1], center[2] + range * Math.cos(t)],
          look: center,
          flat: size,
          near: range / 1000,
          far: range * 3,
          sky: ["#35456a", "#19243c"],
          shadows: false,
          light: ["#dae5ff", "#b497a0"],
          sun: { from: [Math.sin(t - 0.55) * 5, 4, Math.cos(t - 0.55) * 5], power: 1.9 },
          things: [{ model, face, clip, time, loop: false }],
        });
        if (!survey && i === 0) image = canvas.toDataURL("image/png");
        pen.fillText(label, left + 10, top + 22);
        pen.drawImage(canvas, left + 2, top + 30, side - 4, side - 4);
        v.canvas.width = v.canvas.height = side;
      }
      return { ...(image && { image }), sheet: grid.toDataURL("image/jpeg", 0.93) };
    } finally {
      v.close();
    }
  };
  window.__kit = { preview };
  if (parent !== window) {
    addEventListener("message", async (e) => {
      if (e.source !== parent || e.data?.kit !== "preview") return;
      try {
        parent.postMessage({ kit: "done", value: await preview(...e.data.args) }, "*");
      } catch (error) {
        parent.postMessage({ kit: "failed", message: String(error) }, "*");
      }
    });
    parent.postMessage({ kit: "ready" }, "*");
  }
}
export async function preview(play, url, options) {
  const html =
    '<!doctype html><meta http-equiv="Content-Security-Policy" content="' +
    GAME_CSP +
    '"><script>window.art={model:' +
    JSON.stringify(url).replace(/</g, "\\u003c") +
    "};" +
    stageKitSource() +
    ";(" +
    portrait +
    ")()</script>";
  const result = await play(html, "preview", [options]);
  if (
    !/^data:image\/jpeg;base64,/.test(result?.sheet) ||
    (!options.survey && !/^data:image\/png;base64,/.test(result.image))
  )
    throw new Error("Could not render the face in the Game player.");
  return result;
}
