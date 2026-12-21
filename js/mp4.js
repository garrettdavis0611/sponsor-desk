// Reads size, length, frame rate, codec and audio from an MP4 / MOV without decoding it.
// Only the box headers and the moov box are read, so a 500 MB file costs a few KB.
// read(offset, length) -> Promise<Uint8Array>; size = file size in bytes.

const CODECS = {
  avc1: "h264", avc3: "h264", hvc1: "hevc", hev1: "hevc", mp4v: "mpeg4", av01: "av1", vp09: "vp9",
  apcn: "prores", apch: "prores", apcs: "prores", apco: "prores", ap4h: "prores", ap4x: "prores",
  jpeg: "mjpeg", mjpa: "mjpeg", "png ": "png", rle: "qtrle", "rle ": "qtrle", dvh1: "hevc",
};

const u32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
const u64 = (b, o) => u32(b, o) * 4294967296 + u32(b, o + 4);
const u16 = (b, o) => (b[o] << 8) + b[o + 1];
const type = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

// Children of a box held in memory: [{ type, start (of payload), end }]
function children(b, start, end) {
  const out = [];
  let o = start;
  while (o + 8 <= end) {
    let size = u32(b, o);
    const t = type(b, o + 4);
    let head = 8;
    if (size === 1) { size = u64(b, o + 8); head = 16; }
    else if (size === 0) size = end - o;
    if (size < head || o + size > end) break;
    out.push({ type: t, start: o + head, end: o + size });
    o += size;
  }
  return out;
}

const find = (b, box, t) => children(b, box.start, box.end).find((c) => c.type === t);

async function findMoov(read, size) {
  let o = 0;
  while (o + 8 <= size) {
    const h = await read(o, 16);
    let boxSize = u32(h, 0);
    const t = type(h, 4);
    let head = 8;
    if (boxSize === 1) { boxSize = u64(h, 8); head = 16; }
    else if (boxSize === 0) boxSize = size - o;
    if (boxSize < head) return null;
    if (t === "moov") {
      if (boxSize > 64 * 1024 * 1024) return null;
      return read(o, boxSize);
    }
    o += boxSize;
  }
  return null;
}

function track(b, trak) {
  const mdia = find(b, trak, "mdia");
  if (!mdia) return null;
  const hdlr = find(b, mdia, "hdlr");
  const handler = hdlr ? type(b, hdlr.start + 8) : "";
  const mdhd = find(b, mdia, "mdhd");
  let timescale = 0, duration = 0;
  if (mdhd) {
    const v = b[mdhd.start];
    if (v === 1) { timescale = u32(b, mdhd.start + 20); duration = u64(b, mdhd.start + 24); }
    else { timescale = u32(b, mdhd.start + 12); duration = u32(b, mdhd.start + 16); }
  }
  const stbl = (() => { const minf = find(b, mdia, "minf"); return minf && find(b, minf, "stbl"); })();
  let codec = null, w = 0, h = 0, frames = 0, ticks = 0;
  if (stbl) {
    const stsd = find(b, stbl, "stsd");
    if (stsd && u32(b, stsd.start + 4) > 0) {
      const e = stsd.start + 8; // first sample entry: size(4) type(4) ...
      const four = type(b, e + 4);
      codec = CODECS[four] || four.trim();
      if (handler === "vide") { w = u16(b, e + 32); h = u16(b, e + 34); }
    }
    const stts = find(b, stbl, "stts");
    if (stts) {
      const n = u32(b, stts.start + 4);
      for (let i = 0; i < n; i++) {
        const c = u32(b, stts.start + 8 + i * 8), d = u32(b, stts.start + 12 + i * 8);
        frames += c; ticks += c * d;
      }
    }
  }
  if (handler === "vide" && (!w || !h)) {
    const tkhd = find(b, trak, "tkhd");
    if (tkhd) { // 16.16 fixed point width/height are the last 8 bytes
      w = u32(b, tkhd.end - 8) >>> 16; h = u32(b, tkhd.end - 4) >>> 16;
    }
  }
  return { handler, timescale, duration, codec, w, h, frames, ticks };
}

export async function probeMp4(read, size) {
  const moov = await findMoov(read, size);
  if (!moov) return { error: "This video has no index (it may be cut off or still uploading)" };
  const root = { start: 8, end: moov.length };
  const traks = children(moov, root.start, root.end).filter((c) => c.type === "trak").map((t) => track(moov, t)).filter(Boolean);
  const v = traks.find((t) => t.handler === "vide");
  if (!v) return { error: "No video picture found in this file" };
  const secs = v.timescale ? (v.ticks || v.duration) / v.timescale : 0;
  const fps = secs && v.frames ? v.frames / secs : null;
  return {
    kind: "video", w: v.w, h: v.h,
    duration: secs ? Math.round(secs * 1000) / 1000 : null,
    fps: fps ? Math.round(fps * 1000) / 1000 : null,
    frames: v.frames, codec: v.codec,
    hasAudio: traks.some((t) => t.handler === "soun"),
  };
}

// PNG and JPEG headers: colour type / channel count, without decoding the picture.
export function stillHeader(b) {
  if (b[0] === 0x89 && b[1] === 0x50) {
    const colourType = b[25];
    let hasTrns = false;
    let o = 8;
    while (o + 8 < b.length) {
      const len = u32(b, o), t = type(b, o + 4);
      if (t === "tRNS") hasTrns = true;
      if (t === "IDAT" || t === "IEND") break;
      o += 12 + len;
    }
    return { format: "png", w: u32(b, 16), h: u32(b, 20), mayHaveAlpha: colourType === 4 || colourType === 6 || hasTrns, cmyk: false };
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let o = 2;
    while (o + 9 < b.length) {
      if (b[o] !== 0xff) { o++; continue; }
      const m = b[o + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { format: "jpeg", h: u16(b, o + 5), w: u16(b, o + 7), mayHaveAlpha: false, cmyk: b[o + 9] === 4 };
      }
      o += 2 + u16(b, o + 2);
    }
    return { format: "jpeg", w: 0, h: 0, mayHaveAlpha: false, cmyk: false };
  }
  return null;
}
