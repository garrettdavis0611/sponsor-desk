// Facts about a dropped file, read in the browser. Nothing is uploaded.
import { kindOf } from "./qc.js";
import { probeMp4, stillHeader } from "./mp4.js";

const readSlice = (file) => async (offset, length) =>
  new Uint8Array(await file.slice(offset, Math.min(file.size, offset + length)).arrayBuffer());

export async function probe(file) {
  const kind = kindOf(file.name);
  if (kind === "other") return { kind };
  try {
    return kind === "video" ? await probeVideo(file) : await probeStill(file);
  } catch (e) {
    return { kind, error: kind === "video" ? "This video won't open" : "This picture won't open" };
  }
}

async function probeVideo(file) {
  const facts = await probeMp4(readSlice(file), file.size);
  if (facts.error) return { kind: "video", error: facts.error };
  if (!facts.w || !facts.h) return { kind: "video", error: "Can't read the video size" };
  return facts;
}

async function probeStill(file) {
  const head = stillHeader(await readSlice(file)(0, 1024 * 1024));
  if (!head) return { kind: "still", error: "Not a real PNG or JPG inside (renamed file?)" };
  const bmp = await createImageBitmap(file);
  const facts = { kind: "still", w: bmp.width, h: bmp.height, cmyk: head.cmyk, hasAlpha: false };
  if (head.mayHaveAlpha) facts.hasAlpha = realAlpha(bmp);
  bmp.close();
  return facts;
}

// True only when some pixel is actually see-through (many PNGs carry an unused alpha channel).
function realAlpha(bmp) {
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(bmp, 0, 0);
  const rows = 64; // scan in strips to keep memory flat on 7392-wide art
  for (let y = 0; y < bmp.height; y += rows) {
    const d = g.getImageData(0, y, bmp.width, Math.min(rows, bmp.height - y)).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] < 250) return true;
  }
  return false;
}

// A poster frame for previews and the edge colour: an ImageBitmap of the art as delivered.
export async function posterFrame(file, kind) {
  if (kind === "still") return createImageBitmap(file);
  const url = URL.createObjectURL(file);
  try {
    const v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.preload = "auto"; v.src = url;
    await new Promise((ok, bad) => { v.onloadeddata = ok; v.onerror = () => bad(new Error("no preview")); });
    v.currentTime = Math.min(1, (v.duration || 2) / 2);
    await new Promise((ok) => { v.onseeked = ok; setTimeout(ok, 3000); });
    return await createImageBitmap(v);
  } finally {
    URL.revokeObjectURL(url);
  }
}
