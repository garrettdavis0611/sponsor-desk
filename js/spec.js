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
