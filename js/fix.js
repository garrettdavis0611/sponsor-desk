// Fixes run in the browser and always rebuild from the original file.
// ops = { size: "fit"|"crop"|"stretch"|undefined, wholeSeconds, convert, flatten }
// Fixes only change size, length and format. They never change the creative.
import { place } from "./qc.js";
import { FFmpeg } from "../vendor/ffmpeg/index.js";

// Median colour of the outer 1 px frame: the art's own background.
export function edgeColour(data, w, h) {
  const r = [], g = [], b = [];
  const take = (x, y) => { const i = (y * w + x) * 4; r.push(data[i]); g.push(data[i + 1]); b.push(data[i + 2]); };
  for (let x = 0; x < w; x++) { take(x, 0); take(x, h - 1); }
  for (let y = 0; y < h; y++) { take(0, y); take(w - 1, y); }
  const med = (a) => { a.sort((p, q) => p - q); return a[a.length >> 1]; };
  return [med(r), med(g), med(b)];
}

function bitmapEdge(bmp) {
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(bmp, 0, 0);
  return edgeColour(g.getImageData(0, 0, bmp.width, bmp.height).data, bmp.width, bmp.height);
}

export async function fixStill(file, board, ops) {
  const bmp = await createImageBitmap(file);
  const [r, g, b] = bitmapEdge(bmp);
  const bw = ops.size ? board.w : bmp.width;
  const bh = ops.size ? board.h : bmp.height;
  const c = new OffscreenCanvas(bw, bh);
  const x2d = c.getContext("2d");
  x2d.fillStyle = `rgb(${r},${g},${b})`; // also flattens any see-through areas
  x2d.fillRect(0, 0, bw, bh);
  x2d.imageSmoothingEnabled = true;
  x2d.imageSmoothingQuality = "high";
  if (ops.size) {
    const p = place(bmp.width, bmp.height, bw, bh, ops.size);
    x2d.drawImage(bmp, p.x, p.y, p.sw, p.sh);
  } else {
    x2d.drawImage(bmp, 0, 0);
  }
  bmp.close();
  return c.convertToBlob({ type: "image/png" });
}

// ---------- video (ffmpeg.wasm, loaded on first use: about 35 MB, cached by the browser) ----------

let ff = null;
let loading = null;
let busy = Promise.resolve();

async function engine(onStatus) {
  if (ff) return ff;
  if (!loading) {
    loading = (async () => {
      onStatus?.("Loading the video fixer (first time only, about 35 MB)…");
      const f = new FFmpeg();
      const base = new URL("../vendor/ffmpeg-core/", import.meta.url).href;
      await f.load({ coreURL: base + "ffmpeg-core.js", wasmURL: base + "ffmpeg-core.wasm" });
      ff = f;
      return f;
    })().catch((e) => { loading = null; throw e; });
  }
  return loading;
}

export function videoEngineReady() { return !!ff; }

const even = (n) => n - (n % 2);

// Returns a Blob (video/mp4). onProgress(0..1).
export function fixVideo(file, facts, board, ops, { onProgress, onStatus } = {}) {
  const job = busy.then(() => runVideo(file, facts, board, ops, onProgress, onStatus));
  busy = job.catch(() => {});
  return job;
}

async function runVideo(file, facts, board, ops, onProgress, onStatus) {
  const f = await engine(onStatus);
  const input = "in." + (file.name.split(".").pop() || "mp4").toLowerCase();
  await f.writeFile(input, new Uint8Array(await file.arrayBuffer()));
  try {
    const filters = [];
    if (ops.size && board) {
      onStatus?.("Reading the background colour…");
      await f.exec(["-v", "error", "-ss", "0.5", "-i", input, "-frames:v", "1", "-y", "edge.png"]);
      let rgb = [0, 0, 0];
      try {
        const png = await f.readFile("edge.png");
        rgb = bitmapEdge(await createImageBitmap(new Blob([png], { type: "image/png" })));
        await f.deleteFile("edge.png");
      } catch { /* very short clip: fall back to black */ }
      const hex = rgb.map((v) => v.toString(16).padStart(2, "0")).join("");
      let { sw, sh, x, y } = place(facts.w, facts.h, board.w, board.h, ops.size);
      if (ops.size === "fit") { // H.264 needs even sizes; never round past the board
        sw = Math.min(sw + (sw % 2), even(board.w)); sh = Math.min(sh + (sh % 2), even(board.h));
        x = Math.floor((board.w - sw) / 2); y = Math.floor((board.h - sh) / 2);
        filters.push(`scale=${sw}:${sh}:flags=lanczos`, `pad=${board.w}:${board.h}:${Math.max(0, x)}:${Math.max(0, y)}:color=0x${hex}`);
      } else if (ops.size === "crop") {
        filters.push(`scale=${sw + (sw % 2)}:${sh + (sh % 2)}:flags=lanczos`, `crop=${board.w}:${board.h}`);
      } else {
        filters.push(`scale=${board.w}:${board.h}:flags=lanczos`);
      }
    }
    const fps = Math.round((board && board.fps) || facts.fps || 30);
    const args = ["-v", "error", "-i", input];
    if (ops.wholeSeconds && facts.duration) args.push("-t", String(Math.max(1, Math.floor(facts.duration + 0.02))));
    if (filters.length) args.push("-vf", filters.join(","));
    args.push("-r", String(fps), "-c:v", "libx264", "-preset", "veryfast", "-crf", "16",
      "-pix_fmt", "yuv420p", "-an", "-movflags", "+faststart", "-y", "out.mp4");
    const total = (ops.wholeSeconds ? Math.floor(facts.duration + 0.02) : facts.duration) || 1;
    const onLog = ({ message }) => {
      const m = /time=(\d+):(\d+):([\d.]+)/.exec(message);
      if (m) onProgress?.(Math.min(1, (+m[1] * 3600 + +m[2] * 60 + +m[3]) / total));
    };
    const onProg = ({ progress }) => { if (progress > 0 && progress <= 1) onProgress?.(progress); };
    f.on("log", onLog); f.on("progress", onProg);
    onStatus?.("Building the fixed video…");
    let code;
    try { code = await f.exec(args); } finally { f.off("log", onLog); f.off("progress", onProg); }
    if (code !== 0) throw new Error("The video fixer couldn't convert this file");
    const out = await f.readFile("out.mp4");
    await f.deleteFile("out.mp4");
    return new Blob([out], { type: "video/mp4" });
  } finally {
    await f.deleteFile(input).catch(() => {});
  }
}
