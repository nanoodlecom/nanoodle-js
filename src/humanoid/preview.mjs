/** Runs inside the same isolated page as the Game survey. Only the label,
 * camera and numeric overlays are supplied. No source from the GLB is executed. */
import { craftPage } from "../craft-kit.mjs";
import { bytesToBase64 } from "../data-url.mjs";
import { NanoodleError } from "../errors.mjs";

export const glbURL = (bytes) => "data:model/gltf-binary;base64," + bytesToBase64(bytes);

function previewKit() {
  window.__kit.humanoid = async ({ measure, yaw = 0, joints, parents, clips }) => {
    const kit = window.kit3d,
      model = kit.model(window.art.model);
    await Promise.all([...new Set(model.parts.map((p) => p.look.picture).filter(Boolean))].map((p) => p.decode()));
    const moving = clips?.length > 0;
    const side = measure ? 312 : moving ? 196 : 424;
    const views = clips?.slice(0, 8) ?? [null];
    const cols = measure ? 4 : moving ? 5 : 2;
    const h = model.size[1],
      middle = model.min.map((a, i) => (a + model.max[i]) / 2);
    const span = Math.max(h, model.size[0], model.size[2]) * (moving ? 1.36 : 1.13);
    // Some ANGLE drivers drop parts when copying a multisampled canvas.
    // Render at twice the size and let the sheet do the downsampling.
    const view = kit.view(side * 2, side * 2, { antialias: false }),
      sheet = document.createElement("canvas"),
      g = sheet.getContext("2d");
    const title = 34;
    sheet.width = side * cols;
    sheet.height = (side + title) * views.length;
    g.fillStyle = "#17252e";
    g.fillRect(0, 0, sheet.width, sheet.height);
    const floor = kit.make(kit.build.tube(0.65, 0.65, 0.02, { color: "#8294a1" }, { detail: 60 }));
    const draw = (angle, clip, t, transparent = false) => {
      const a = (angle * Math.PI) / 180,
        look = [...middle];
      if (moving) look[1] += 0.05 * h;
      view.draw({
        eye: [look[0] + Math.sin(a) * h * 3, look[1] + (moving ? 0.35 : 0) * h, look[2] + Math.cos(a) * h * 3],
        look,
        flat: span,
        near: 0.01 * h,
        far: h * 8,
        shadowSize: span,
        shadows: !measure,
        sky: transparent ? null : ["#e5edf1", "#b8c6d2"],
        sun: { from: [5 * Math.sin(a + 0.75), 6, 5 * Math.cos(a + 0.75)] },
        things: [
          { model, clip, time: t, loop: false },
          !measure && !transparent && { model: floor, at: [middle[0], model.min[1] - 0.0105 * h, middle[2]], scale: h },
        ],
      });
      return view.canvas;
    };
    try {
      for (let r = 0; r < views.length; r++) {
        const y = r * (side + title),
          clip = model.clips.find((c) => c.name === views[r]);
        if (moving && !clip) throw new Error("Missing clip after GLB reload.");
        for (let col = 0; col < cols; col++) {
          const x = col * side,
            degrees = moving ? 32 : col * 90 + yaw;
          g.drawImage(
            draw(degrees, clip?.name, clip ? (clip.seconds * col) / (clip.loop ? cols : cols - 1) : 0),
            x,
            y + title,
            side,
            side,
          );
          g.font = "bold 16px sans-serif";
          g.fillStyle = "#f7fafb";
          const label = moving
            ? col
              ? ""
              : clip.name + "   " + clip.seconds.toFixed(2) + " s" + (clip.loop ? "   loop" : "")
            : measure
              ? ["+Z", "+X", "-Z", "-X"][col]
              : ["Front", "Side"][col];
          g.fillText(label, x + 14, y + 23);
          g.fillStyle = "#17252e";
          g.fillRect(x, y + title, 2, side);
          const project = (p) => [
            x + side * (0.5 + (col ? middle[2] - p[2] : p[0] - middle[0]) / span),
            y + title + side * (0.5 + (middle[1] - p[1]) / span),
          ];
          if (measure) {
            g.font = "12px sans-serif";
            for (let k = 0; k <= 100; k += 10) {
              const py = project([0, model.min[1] + (h * k) / 100, 0])[1];
              g.fillText(k, x + 6, py + 4);
              g.fillStyle = "#13293733";
              g.fillRect(x + 28, py, side - 30, 1);
              g.fillStyle = "#17252e";
            }
          }
          if (joints) {
            const pts = joints.map(project);
            g.lineCap = "round";
            for (const [width, color] of [
              [6, "#132937"],
              [2.6, "#60ffdf"],
            ]) {
              g.lineWidth = width;
              g.strokeStyle = color;
              g.beginPath();
              for (let i = 1; i < pts.length; i++) {
                g.moveTo(...pts[parents[i]]);
                g.lineTo(...pts[i]);
              }
              g.stroke();
            }
            g.lineWidth = 1.5;
            g.strokeStyle = "#132937";
            g.fillStyle = "#ffe384";
            for (const p of pts) {
              g.beginPath();
              g.arc(...p, 4, 0, 2 * Math.PI);
              g.fill();
              g.stroke();
            }
          }
        }
      }
      const out = { sheet: sheet.toDataURL("image/jpeg", 0.91) };
      if (!measure) {
        view.canvas.width = view.canvas.height = 960;
        const clip = model.clips.find((c) => c.name === clips?.[0]);
        const still = document.createElement("canvas");
        still.width = still.height = 640;
        still.getContext("2d").drawImage(draw(28, clip?.name, clip ? clip.seconds * 0.48 : 0, true), 0, 0, 640, 640);
        out.image = still.toDataURL("image/png");
      }
      return out;
    } finally {
      view.close();
    }
  };
}

export async function preview(play, url, options) {
  const page = craftPage("", { art: { model: url }, three: true, setup: previewKit });
  const out = await play(page, "humanoid", [options]);
  if (
    !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(out?.sheet) ||
    (!options.measure && !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(out?.image))
  )
    throw new NanoodleError("Could not draw the character. Check WebGL 2.", { code: "media-failed" });
  return out;
}
