// The venue spec: boards, sports and who gets the package. It travels inside the link
// (#s=...), so this public site holds no school's details. The hash never reaches a server.
import { deflateSync, inflateSync, strToU8, strFromU8 } from "../vendor/fflate/fflate.js";

const b64url = (u8) => {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const unb64url = (s) => {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

export function encodeSpec(spec) {
  return b64url(deflateSync(strToU8(JSON.stringify(spec)), { level: 9 }));
}

export function decodeSpec(text) {
  return validateSpec(JSON.parse(strFromU8(inflateSync(unb64url(text)))));
}

const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const str = (v, max = 80) => typeof v === "string" && v.trim().length > 0 && v.length <= max;

// Throws with a plain message if the spec is malformed. Returns a clean copy.
export function validateSpec(s) {
  if (!s || s.v !== 1 || !Array.isArray(s.venues) || !s.venues.length) throw new Error("This link has no venues in it");
  const clean = {
    v: 1,
    school: str(s.school) ? s.school.trim() : "",
    sendTo: typeof s.sendTo === "string" && /^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/i.test(s.sendTo) ? s.sendTo : "",
    sendName: str(s.sendName, 40) ? s.sendName.trim() : "",
    venues: [],
  };
  const ids = new Set();
  for (const v of s.venues) {
    if (!str(v.id, 30) || !str(v.name) || ids.has(v.id)) throw new Error("A venue is missing its name");
    ids.add(v.id);
    const sports = (v.sports || []).filter((x) => str(x.name) && str(x.tag, 30)).map((x) => ({ name: x.name.trim(), tag: x.tag.trim() }));
    if (!sports.length) throw new Error(`${v.name} has no sports`);
    const boardIds = new Set();
    const boards = [];
    for (const b of v.boards || []) {
      if (!str(b.id, 30) || !str(b.name) || !int(b.w, 1, 20000) || !int(b.h, 1, 20000) || boardIds.has(b.id))
        throw new Error(`A board at ${v.name} has a bad name or size`);
      boardIds.add(b.id);
      boards.push({
        id: b.id, name: b.name.trim(), w: b.w, h: b.h,
        accepts: ["video", "still"].includes(b.accepts) ? b.accepts : "any",
        fps: int(b.fps, 1, 240) ? b.fps : 0,
        file: str(b.file) ? b.file.trim() : "",
        folder: str(b.folder) ? b.folder.trim() : "",
        sports: Array.isArray(b.sports) ? b.sports.filter((t) => sports.some((x) => x.tag === t)) : [],
        alias: b.alias && typeof b.alias === "object"
          ? Object.fromEntries(Object.entries(b.alias).filter(([k, n]) => sports.some((x) => x.tag === k) && str(n)))
          : {},
        hints: Array.isArray(b.hints) ? b.hints.filter((h) => str(h, 30)) : [],
      });
    }
    clean.venues.push({ id: v.id, name: v.name.trim(), sports, boards });
  }
  return clean;
}

// Boards that play this sport, with the sport's own board name applied.
export function boardsFor(venue, tag) {
  return venue.boards
    .filter((b) => !b.sports.length || b.sports.includes(tag))
    .map((b) => {
      const alias = b.alias[tag];
      return {
        ...b,
        name: alias || b.name,
        label: alias ? `${alias} LED` : b.file || `${b.name} LED`,
        folderName: (alias ? "" : b.folder) || `${(alias || b.name).toUpperCase()}_${b.w}x${b.h}`,
        hints: [...b.hints, b.name],
      };
    });
}

export function clean(s) {
  const out = [...(s || "")].filter((ch) => /[\p{L}\p{N} .&'-]/u.test(ch)).join("").replace(/\s+/g, " ").trim();
  return out || "Unknown";
}

// <Sponsor>_<Sport>_<Board label>_<W>x<H>[_Tag].<ext>, safe on Windows and easy to type.
export function readyName(sponsor, tag, board, ext, variant = "") {
  const parts = [clean(sponsor), clean(tag), `${clean(board.label)}_${board.w}x${board.h}`];
  if (variant && variant.trim()) parts.push(clean(variant));
  return parts.join("_") + "." + ext;
}

// ---------------------------------------------------------------- shared games
// A game's loop setup (no files) travels in the link as #g=..., the same way the venue spec does.
const CHANGES = new Set(["add", "update", "remove", "none"]);
const cleanName = (s) => String(s || "").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);

// Small stable fingerprint, so opening the same shared link twice doesn't make two games.
function fingerprint(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

export function encodeGame(game) {
  const body = { v: 1, venue: game.venue, si: game.sportIx, d: game.date || "", o: game.opponent || "",
    sp: game.sponsors.map((s) => [s.name, s.change, s.seconds ?? null, s.plays, s.tag || "", s.note || ""]),
    ord: game.order.map((name) => game.sponsors.findIndex((s) => s.name === name)).filter((i) => i >= 0) };
  body.id = fingerprint(JSON.stringify(body));
  return b64url(deflateSync(strToU8(JSON.stringify(body)), { level: 9 }));
}

export function decodeGame(text) {
  let g;
  try { g = JSON.parse(strFromU8(inflateSync(unb64url(text)))); } catch { throw new Error("the game in this link is damaged"); }
  if (!g || g.v !== 1 || !Array.isArray(g.sp) || !Array.isArray(g.ord)) throw new Error("the game in this link is damaged");
  const sponsors = [];
  for (const row of g.sp.slice(0, 80)) {
    if (!Array.isArray(row)) continue;
    const name = cleanName(row[0]);
    if (!name || sponsors.some((s) => s.name === name)) continue;
    sponsors.push({
      name,
      change: CHANGES.has(row[1]) ? row[1] : "none",
      seconds: int(row[2], 1, 600) ? row[2] : null,
      plays: int(row[3], 1, 20) ? row[3] : 1,
      tag: typeof row[4] === "string" ? row[4].slice(0, 24) : "",
      note: typeof row[5] === "string" ? row[5].slice(0, 200) : "",
    });
  }
  const order = g.ord.slice(0, 400).filter((i) => int(i, 0, g.sp.length - 1)).map((i) => cleanName(g.sp[i][0])).filter((n) => sponsors.some((s) => s.name === n));
  return {
    id: typeof g.id === "string" ? g.id.slice(0, 20) : "",
    venue: typeof g.venue === "string" ? g.venue.slice(0, 40) : "",
    sportIx: int(g.si, 0, 30) ? g.si : 0,
    date: /^\d{4}-\d{2}-\d{2}$/.test(g.d) ? g.d : "",
    opponent: typeof g.o === "string" ? g.o.replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 60) : "",
    sponsors, order,
  };
}
