// A freshly sliced pose is mostly transparent. Keep the nonzero pixels long
// enough to render it without inflating the same PNG again. Decompressing a
// dozen 5 MiB strips back to back can stall WebKit. The APNG is still the
// portable output and the sole input for imported or larger animations.
const sessions = new WeakMap();
const MAX_POSE_BYTES = 4 * 1024 * 1024;
const MAX_URL_CHARS = 1024 * 1024;

// The player shares one abort signal across the steps in a local run.
// An editor with independent step signals can supply a workspace instead.
function owner(ctx) {
  return ctx?.spriteSession ?? (typeof document !== "undefined" && ctx?.signal);
}

export function collectPoses(ctx) {
  const key = owner(ctx);
  if (!key || typeof key !== "object") return;
  sessions.delete(key);
  let poses = [], remaining = MAX_POSE_BYTES;
  return {
    add(rgba) {
      if (!poses) return;
      // Store pixel index and RGBA together. The view is local to this
      // machine and restored with the same byte order. No atlas is retained.
      const words = new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.byteLength / 4);
      let count = 0;
      for (let i = 0; i < words.length; i++) {
        if (words[i] && ++count * 8 > remaining) {
          poses = null;
          return;
        }
      }
      const pairs = new Uint32Array(2 * count);
      for (let i = 0, at = 0; i < words.length; i++) {
        if (!words[i]) continue;
        pairs[at++] = i;
        pairs[at++] = words[i];
      }
      remaining -= pairs.byteLength;
      poses.push(pairs);
    },
    save(sheet) {
      if (poses && sheet.length <= MAX_URL_CHARS) sessions.set(key, {sheet, poses});
    },
  };
}

export function poseReader(ctx, sheet, sequence) {
  const saved = sessions.get(owner(ctx));
  if (!saved || saved.sheet !== sheet || saved.poses.length !== sequence.length) return;
  // A draw is synchronous. Each renderer can reuse one buffer across all
  // its poses, including when it loops around again on a turntable.
  const words = new Uint32Array(sequence.width * sequence.height);
  const rgba = new Uint8ClampedArray(words.buffer);
  return index => {
    const pairs = saved.poses[index];
    words.fill(0);
    for (let i = 0; i < pairs.length; i += 2) words[pairs[i]] = pairs[i + 1];
    return rgba;
  };
}
