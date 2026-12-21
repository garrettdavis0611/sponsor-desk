// QC rules, ported from the desktop app (sponsordesk/qc.py, rules v2) so both agree.
// Pure functions: facts about one file + the venue's boards -> { board, findings }.
// Files are matched to boards by measured pixels, never by words in the filename.
//
// A finding is { level: "fail"|"ask"|"warn"|"info", code, title, msg, fix, ...extra }.
// "ask" means a person has to choose (two boards share a size); it blocks like "fail".

export const OK_VIDEO_CODECS = new Set(["h264"]);

const STILL_EXT = new Set(["png", "jpg", "jpeg"]);
const VIDEO_EXT = new Set(["mp4", "mov", "m4v"]);

export function extOf(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name || "");
  return m ? m[1].toLowerCase() : "";
}

export function kindOf(name) {
  const e = extOf(name);
  if (STILL_EXT.has(e)) return "still";
  if (VIDEO_EXT.has(e)) return "video";
  return "other";
}

// First chunk of the filename before an underscore: "Bertuccis_West_3400x112.mp4" -> "Bertuccis".
export function guessSponsor(filename) {
  const stem = (filename || "").replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "").trim();
  const first = stem.split(/_+/)[0].replace(/\s*[-–]\s*$/, "").trim();
  return first || stem || "Unknown";
}

function shapeDistance(w, h, b) {
  return Math.abs(Math.log((w / h) / (b.w / b.h)));
}

// All boards exactly this size, and the closest board (shape first, then size).
export function matchBoards(w, h, boards) {
  if (!w || !h || !boards.length) return { exact: [], closest: null };
  const exact = boards.filter((b) => b.w === w && b.h === h);
  if (exact.length) return { exact, closest: exact[0] };
  let best = null;
  let bestKey = null;
  for (const b of boards) {
    const key = [Math.round(shapeDistance(w, h, b) * 100) / 100, Math.abs(Math.log(w / b.w))];
    if (!bestKey || key[0] < bestKey[0] || (key[0] === bestKey[0] && key[1] < bestKey[1])) {
      best = b;
      bestKey = key;
    }
  }
  return { exact: [], closest: best };
}

export function aspectClose(w, h, b, tol = 0.01) {
  return Math.abs((w / h) / (b.w / b.h) - 1) <= tol;
}

// Board the filename points at, if exactly one board wins. Uses the board's name, its
// per-sport names and any extra hint words ("vom", "court"). Longest matching term wins.
export function namedBoard(filename, boards) {
  const low = (filename || "").replace(/^.*[\\/]/, "").toLowerCase().replace(/[_\-.]+/g, " ");
  let best = null;
  let bestLen = 0;
  let tie = false;
  for (const b of boards) {
    const terms = [b.name, ...Object.values(b.alias || {}), ...(b.hints || [])];
    for (const t of terms) {
      const term = (t || "").toLowerCase().trim();
      if (term.length < 4) continue;
      const re = new RegExp(`(^|[^a-z0-9])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`);
      if (!re.test(low)) continue;
      if (term.length > bestLen) {
        best = b;
        bestLen = term.length;
        tie = false;
      } else if (term.length === bestLen && best && best.id !== b.id) {
        tie = true;
      }
    }
  }
  return tie ? null : best;
}

const px = (w, h) => `${w}×${h}`;

// boards: the boards that play this sport. assigned: a board id a person picked (overrides pixels).
export function check(filename, facts, boards, assigned = null) {
  const findings = [];
  const add = (level, code, title, msg, fix = null, extra = {}) =>
    findings.push({ level, code, title, msg, fix, ...extra });

  if (facts.error) {
    add("fail", "unreadable", "Can't open this file", `${facts.error}. Ask the sponsor to send it again.`);
    return { board: null, findings };
  }
  if (facts.kind === "other") {
    add("fail", "format", "Not a file the boards can play",
      "Boards play PNG, JPG, MP4 and MOV. Export it as one of those and drop it in again.");
    return { board: null, findings };
  }
  if (!boards.length) {
    add("fail", "no_boards", "No boards for this sport", "Pick the sport at the top first.");
    return { board: null, findings };
  }

  const { w, h } = facts;
  const { exact, closest } = matchBoards(w, h, boards);
  const named = namedBoard(filename, boards);
  let board = assigned ? boards.find((b) => b.id === assigned) || null : null;

  if (!board && exact.length === 1) board = exact[0];
  if (!board && exact.length > 1) {
    // Two boards share this size. The filename can settle it; otherwise a person picks.
    if (named && exact.includes(named)) board = named;
    else {
      add("ask", "pick_board", "Which board is this for?",
        `${exact.map((b) => b.name).join(" and ")} are both ${px(w, h)}. Pick one.`,
        null, { choices: exact.map((b) => b.id) });
      return { board: null, findings };
    }
  }

  if (board && (w !== board.w || h !== board.h)) sizeFindings(add, w, h, board);
  if (!board) {
    // Best guess: exact shape (a pure resize) beats the filename, because delivered
    // filenames are often wrong; otherwise the filename, then the closest shape.
    let suggest, why;
    if (closest && aspectClose(w, h, closest)) [suggest, why] = [closest, "it's the same shape"];
    else if (named) [suggest, why] = [named, "the filename says so"];
    else [suggest, why] = [closest, "it's the closest shape"];
    add("fail", "no_board", "Doesn't match any board",
      `It's ${px(w, h)} and no board is that size. Most likely it's for ${suggest.name} ` +
      `${px(suggest.w, suggest.h)} (${why}).`, "fit", { suggest: suggest.id });
  }

  if (named && board && named.id !== board.id) {
    add("info", "name_mismatch", `Filename says ${named.name}`,
      `But it's sized for ${board.name}, so it's filed there. The finished file gets the right name.`,
      null, { named: named.id });
  }

  const accepts = board?.accepts || "any";
  if (board && accepts === "video" && facts.kind === "still")
    add("fail", "needs_video", `${board.name} only plays video`, "This is a still. Ask the sponsor for a video version.");
  if (board && accepts === "still" && facts.kind === "video")
    add("fail", "needs_still", `${board.name} only plays stills`, "This is a video. Ask the sponsor for a still.");

  if (facts.kind === "video") videoFindings(add, facts, board?.fps || 0);
  else stillFindings(add, facts);
  return { board, findings };
}

function sizeFindings(add, w, h, b) {
  const sizes = `It's ${px(w, h)} and ${b.name} is ${px(b.w, b.h)}.`;
  if (aspectClose(w, h, b)) {
    const pct = Math.round((b.w / w) * 100);
    const small = w < b.w;
    add("fail", "wrong_size", `Too ${small ? "small" : "big"} for ${b.name}`,
      `${sizes} Same shape, so it can be ${small ? "enlarged" : "shrunk"} to ${pct}% and fill the board exactly.`, "fit");
  } else if (h === b.h && w > b.w) {
    add("fail", "too_wide", `Too wide for ${b.name}`,
      `${sizes} It's ${w - b.w} px too wide. Shrink it to fit, or trim the sides.`, "fit");
  } else {
    const band = w / h < b.w / b.h ? "the sides" : "the top and bottom";
    add("fail", "wrong_shape", `Wrong shape for ${b.name}`,
      `${sizes} Fitting it leaves a band on ${band}, filled with the art's own background colour.`, "fit");
  }
}

function videoFindings(add, f, boardFps) {
  const d = f.duration;
  if (!d || d < 1) add("fail", "too_short", "Shorter than 1 second", "Ask the sponsor for the full spot.");
  else if (Math.abs(d - Math.round(d)) > 0.02)
    add("warn", "not_whole_seconds", `Runs ${d.toFixed(2)} seconds`,
      `Boards drift out of sync unless every spot is whole seconds. Trimmed to ${Math.floor(d + 0.02)} s.`, "whole_seconds");
  const fps = f.fps;
  if (fps && boardFps && Math.round(fps) !== boardFps)
    add("warn", "fps_mismatch", `${+fps.toFixed(3)} fps, board runs ${boardFps}`,
      `Converted to ${boardFps} fps so it plays smoothly.`, "convert");
  else if (fps && Math.abs(fps - Math.round(fps)) > 0.01)
    add("warn", "fractional_fps", `Frame rate ${+fps.toFixed(3)}`,
      `Converted to ${Math.round(fps)} fps so every board stays in sync.`, "convert");
  if (!OK_VIDEO_CODECS.has(f.codec))
    add("warn", "codec", `Video format ${String(f.codec || "unknown").toUpperCase()}`,
      "Converted to H.264, which every board plays.", "convert");
  if (f.hasAudio)
    add("info", "audio", "Has sound", "Boards are silent. The sound is dropped if the file gets converted.");
}

function stillFindings(add, f) {
  if (f.cmyk)
    add("fail", "cmyk", "Print colours (CMYK)",
      "Made for print, so it looks washed out on LED. Converted to screen colours.", "flatten");
  if (f.hasAlpha)
    add("warn", "transparency", "See-through areas",
      "Transparent parts show as black on LED. Filled with the art's background colour.", "flatten");
}

// Codes nothing here can fix: the sponsor has to send new art.
export const UNFIXABLE = new Set(["unreadable", "format", "no_boards", "too_short", "needs_video", "needs_still"]);

export function status(findings) {
  if (findings.some((x) => UNFIXABLE.has(x.code))) return "new_art";
  if (findings.some((x) => x.level === "ask")) return "ask";
  if (findings.some((x) => x.level === "fail")) return "fix";
  if (findings.some((x) => x.level === "warn")) return "fix";
  return "ready";
}

// The safe one-click plan: fit (never crop or stretch), trim, convert, flatten.
export function autoPlan(facts, findings, board) {
  if (findings.some((x) => UNFIXABLE.has(x.code) || x.level === "ask")) return null;
  const codes = new Set(findings.map((x) => x.code));
  const ops = {};
  if (["wrong_size", "too_wide", "wrong_shape", "no_board"].some((c) => codes.has(c))) ops.size = "fit";
  if (codes.has("not_whole_seconds")) ops.wholeSeconds = true;
  if (codes.has("cmyk") || codes.has("transparency")) ops.flatten = true;
  if (facts.kind === "video" && (codes.has("codec") || codes.has("fps_mismatch") || codes.has("fractional_fps") || ops.size || ops.wholeSeconds))
    ops.convert = true;
  const suggest = findings.find((x) => x.code === "no_board")?.suggest || null;
  return { board: board?.id || suggest, ops };
}

// Where the art lands on the board for a size mode: scaled size and offset.
export function place(w, h, bw, bh, mode) {
  // Stretch, or the same shape within 1%: fill the board exactly (no 1 px slivers).
  if (mode === "stretch" || Math.abs((w / h) / (bw / bh) - 1) <= 0.01) return { sw: bw, sh: bh, x: 0, y: 0 };
  const scale = (mode === "crop" ? Math.max : Math.min)(bw / w, bh / h);
  const sw = Math.max(1, Math.round(w * scale));
  const sh = Math.max(1, Math.round(h * scale));
  return { sw, sh, x: Math.floor((bw - sw) / 2), y: Math.floor((bh - sh) / 2) };
}

// Whole seconds a video file will run after the fix (or as delivered).
export function playSeconds(facts, ops = {}) {
  if (facts.kind !== "video" || !facts.duration) return null;
  return ops.wholeSeconds ? Math.max(1, Math.floor(facts.duration + 0.02)) : Math.round(facts.duration * 100) / 100;
}

// Creative tag after the size in a delivered name: "..._4616x112_Bandanna.png" -> "Bandanna".
export function guessVariant(filename) {
  const stem = (filename || "").replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "");
  const m = /\d{2,5}x\d{2,5}[_ -]+(.+)$/i.exec(stem);
  return m ? m[1].replace(/_/g, " ").trim().slice(0, 24) : "";
}
