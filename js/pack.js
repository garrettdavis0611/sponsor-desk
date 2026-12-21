// The package the sponsorship team sends: build-ready files named and foldered the way the board
// operator builds loops, the untouched originals, anything that needs new art, and a
// change sheet. Pure text builders are exported for tests; zip() runs in the browser.
import { Zip, ZipPassThrough, strToU8 } from "../vendor/fflate/fflate.js";

export const CHANGE_WORDS = { add: "ADD", update: "UPDATE", remove: "REMOVE", none: "CHECK ONLY" };

const pad = (s, n) => (s + " ".repeat(n)).slice(0, Math.max(n, s.length));

export function prettyDate(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || "")) return "date not set";
  const d = new Date(iso + "T12:00:00");
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

export function shortDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  return m ? `${+m[2]}/${+m[3]}` : "";
}

export function packageName(game) {
  const opp = (game.opponent || "Opponent").replace(/[^\p{L}\p{N} .&'-]/gu, "").trim() || "Opponent";
  return `${game.sport} ${game.date || "no-date"} vs ${opp} - LED changes`;
}

// game: { venue, sport, date, opponent, sender }
// rows: [{ sponsor, change, seconds, plays, note, files: [{ board, out, source, fixes, status, reason }] }]
export function changeSheet(game, rows) {
  const L = [];
  L.push(`LED CHANGES: ${game.sport} vs ${game.opponent || "?"}`);
  L.push(`${prettyDate(game.date)} at ${game.venue}`);
  if (game.sender) L.push(`Sent by ${game.sender}`);
  L.push("");
  const active = rows.filter((r) => r.change !== "none");
  if (!active.length) L.push("No loop changes, files checked only.");
  for (const r of active) {
    const len = r.change === "remove" ? "" : `${r.seconds ? ":" + String(r.seconds).padStart(2, "0") : ":??"}  x${r.plays || 1} in loop`;
    const where = r.change === "remove" ? "all boards" : [...new Set(r.files.filter((f) => f.status !== "new_art").map((f) => f.board))].join(", ") || "no files yet";
    L.push(`${pad(CHANGE_WORDS[r.change], 8)}${pad(r.sponsor, 24)}${pad(len, 18)}${where}`);
    if (r.note) L.push(`        note: ${r.note}`);
  }
  const ready = rows.flatMap((r) => r.files.filter((f) => f.status !== "new_art"));
  const art = rows.flatMap((r) => r.files.filter((f) => f.status === "new_art").map((f) => ({ ...f, sponsor: r.sponsor })));
  if (ready.length) {
    L.push("", "BUILD READY");
    for (const f of ready) L.push(`  ${f.out}`, `      from ${f.source}${f.fixes ? "  (" + f.fixes + ")" : ""}`);
  }
  if (art.length) {
    L.push("", "NEEDS NEW ART (not usable yet)");
    for (const f of art) L.push(`  ${f.sponsor}: ${f.source}`, `      ${f.reason}`);
  }
  L.push("", "Checked and fixed with Sponsor Desk. Files are matched to boards by their pixel size.");
  return L.join("\r\n");
}

const csvCell = (v) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // keep spreadsheet formulas out
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function changeCsv(game, rows) {
  const out = [["date", "sport", "opponent", "change", "sponsor", "seconds", "plays_per_loop", "board", "file", "delivered_as", "fixes", "status", "note"]];
  for (const r of rows) {
    const files = r.files.length ? r.files : [null];
    for (const f of files)
      out.push([game.date, game.sport, game.opponent, CHANGE_WORDS[r.change], r.sponsor, r.change === "remove" ? "" : r.seconds,
        r.change === "remove" ? "" : r.plays, f?.board || "", f?.out || "", f?.source || "", f?.fixes || "",
        f ? (f.status === "new_art" ? "needs new art" : "ready") : "", r.note || ""]);
  }
  return out.map((row) => row.map(csvCell).join(",")).join("\r\n");
}

// entries: [{ path, data: Blob | Uint8Array | string }] -> Blob (stored, not compressed:
// video and PNG don't shrink, and storing keeps big packages fast).
export async function zip(entries, onProgress) {
  const chunks = [];
  let done;
  const finished = new Promise((ok, bad) => { done = { ok, bad }; });
  const z = new Zip((err, chunk, final) => {
    if (err) return done.bad(err);
    chunks.push(chunk);
    if (final) done.ok();
  });
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const file = new ZipPassThrough(e.path);
    file.mtime = new Date();
    z.add(file);
    if (typeof e.data === "string") file.push(strToU8(e.data), true);
    else if (e.data instanceof Uint8Array) file.push(e.data, true);
    else {
      const reader = e.data.stream().getReader();
      for (;;) {
        const { value, done: end } = await reader.read();
        if (end) { file.push(new Uint8Array(0), true); break; }
        file.push(value);
      }
    }
    onProgress?.((i + 1) / entries.length);
  }
  z.end();
  await finished;
  return new Blob(chunks, { type: "application/zip" });
}
