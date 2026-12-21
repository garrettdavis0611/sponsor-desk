// node --test tests/   (needs ffmpeg on PATH for the video fixtures)
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, openSync, readSync, fstatSync, closeSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, status, autoPlan, guessSponsor, namedBoard, place, playSeconds } from "../js/qc.js";
import { probeMp4, stillHeader } from "../js/mp4.js";
import { encodeSpec, decodeSpec, validateSpec, boardsFor, readyName } from "../js/spec.js";
import { changeSheet, changeCsv, packageName } from "../js/pack.js";

// A made-up venue (the real ones live in links, never in this repo).
const SPEC = {
  v: 1, school: "Test U", sendTo: "ops@example.com", sendName: "Ops",
  venues: [
    { id: "stadium", name: "Test Stadium", sports: [{ name: "Football", tag: "Football" }],
      boards: [
        { id: "east", name: "East", w: 4616, h: 112, file: "East Ribbon LED", folder: "EAST_4616x112" },
        { id: "west", name: "West", w: 3400, h: 112, file: "West Ribbon LED" },
        { id: "endzone", name: "Endzone Upper", w: 3264, h: 112, hints: ["endzone"] },
      ] },
    { id: "arena", name: "Test Arena",
      sports: [{ name: "Men's Basketball", tag: "Basketball" }, { name: "Men's Hockey", tag: "Hockey" }],
      boards: [
        { id: "baseline", name: "Baseline", w: 7392, h: 168, alias: { Hockey: "Horseshoe" } },
        { id: "entry", name: "Entry", w: 512, h: 192, alias: { Hockey: "Host Voms" }, hints: ["host voms"] },
        { id: "endcourt", name: "End Court", w: 512, h: 192, sports: ["Basketball"] },
      ] },
  ],
};
const spec = validateSpec(SPEC);
const football = boardsFor(spec.venues[0], "Football");
const hoops = boardsFor(spec.venues[1], "Basketball");
const hockey = boardsFor(spec.venues[1], "Hockey");
const still = (w, h, extra = {}) => ({ kind: "still", w, h, ...extra });
const video = (w, h, extra = {}) => ({ kind: "video", w, h, duration: 30, fps: 30, codec: "h264", hasAudio: false, ...extra });
const codes = (r) => r.findings.map((f) => f.code);

test("matches by pixels, not by the board word in the filename", () => {
  const r = check("Bertuccis_West Ribbon_4616x112.mp4", video(4616, 112), football);
  assert.equal(r.board.id, "east");
  assert.deepEqual(codes(r), ["name_mismatch"]);
  assert.equal(status(r.findings), "ready");
});

test("same shape, wrong size: enlarge to fit, auto-fix fits", () => {
  const r = check("AVO_West.mp4", video(2246, 74), football);
  assert.equal(r.board, null);
  const nb = r.findings.find((f) => f.code === "no_board");
  assert.equal(nb.suggest, "west");
  assert.match(nb.msg, /same shape/);
  const plan = autoPlan(video(2246, 74), r.findings, r.board);
  assert.deepEqual(plan, { board: "west", ops: { size: "fit", convert: true } });
});

test("assigned board gives size findings and plain-English wording", () => {
  const r = check("x.png", still(3264, 120), football, "endzone");
  assert.equal(r.board.id, "endzone");
  const f = r.findings.find((x) => x.code === "wrong_shape");
  assert.match(f.title, /Wrong shape for Endzone Upper/);
  assert.match(f.msg, /band on the sides/);
});

test("too wide at the right height", () => {
  const r = check("x.png", still(3500, 112), football, "west");
  assert.ok(codes(r).includes("too_wide"));
});

test("video timing checks: fractional length, fractional fps, codec, audio", () => {
  const r = check("x.mov", video(4616, 112, { duration: 30.03, fps: 29.97, codec: "prores", hasAudio: true }), football);
  assert.deepEqual(codes(r).sort(), ["audio", "codec", "fractional_fps", "not_whole_seconds"]);
  assert.equal(status(r.findings), "fix");
  assert.deepEqual(autoPlan(video(4616, 112), r.findings, r.board).ops, { wholeSeconds: true, convert: true });
  assert.equal(playSeconds({ kind: "video", duration: 30.03 }, { wholeSeconds: true }), 30);
});

test("unfixable things need new art", () => {
  assert.equal(status(check("x.psd", { kind: "other" }, football).findings), "new_art");
  assert.equal(status(check("x.mp4", video(4616, 112, { duration: 0.5 }), football).findings), "new_art");
  assert.equal(autoPlan(video(1, 1), check("x.psd", { kind: "other" }, football).findings, null), null);
});

test("stills: CMYK and see-through areas get flattened", () => {
  const r = check("x.jpg", still(4616, 112, { cmyk: true }), football);
  assert.equal(r.findings[0].code, "cmyk");
  assert.deepEqual(autoPlan(still(4616, 112), r.findings, r.board).ops, { flatten: true });
  assert.equal(check("x.png", still(4616, 112, { hasAlpha: true }), football).findings[0].level, "warn");
});

test("two boards share a size: the filename decides, else a person picks", () => {
  const ask = check("Casella_512x192.mp4", video(512, 192), hoops);
  assert.equal(ask.findings[0].level, "ask");
  assert.deepEqual(ask.findings[0].choices, ["entry", "endcourt"]);
  assert.equal(autoPlan(video(512, 192), ask.findings, null), null);
  assert.equal(check("Casella_Basketball_End Court LED_512x192.mp4", video(512, 192), hoops).board.id, "endcourt");
  assert.equal(check("Casella_Entry_512x192.mp4", video(512, 192), hoops).board.id, "entry");
  // hockey has no court boards, so no question
  assert.equal(check("Casella_512x192.mp4", video(512, 192), hockey).board.id, "entry");
});

test("per-sport board names and file names", () => {
  assert.equal(hockey.find((b) => b.id === "baseline").name, "Horseshoe");
  assert.equal(hoops.find((b) => b.id === "baseline").label, "Baseline LED");
  assert.equal(readyName("McGovern", "Football", football[0], "mp4"), "McGovern_Football_East Ribbon LED_4616x112.mp4");
  assert.equal(readyName("Saiph Capital", "Football", football[1], "png", "Bandanna"), "Saiph Capital_Football_West Ribbon LED_3400x112_Bandanna.png");
  assert.equal(readyName("Coke", "Hockey", hockey[0], "mp4"), "Coke_Hockey_Horseshoe LED_7392x168.mp4");
  assert.equal(readyName('Bad/Name:"x"', "Football", football[2], "png"), "BadNamex_Football_Endzone Upper LED_3264x112.png");
  assert.equal(football[0].folderName, "EAST_4616x112");
  assert.equal(hockey[0].folderName, "HORSESHOE_7392x168");
  // Horseshoe in a hockey filename still points at the board via the base name too
  assert.equal(namedBoard("Coke_Baseline.mp4", hockey).id, "baseline");
});

test("sponsor guess and placement maths", () => {
  assert.equal(guessSponsor("Bertuccis_West Ribbon LED_3400x112.mp4"), "Bertuccis");
  assert.equal(guessSponsor("Acme Health - Endzone.png"), "Acme Health - Endzone");
  assert.deepEqual(place(2246, 74, 3400, 112, "fit"), { sw: 3400, sh: 112, x: 0, y: 0 });
  assert.deepEqual(place(1000, 100, 3400, 112, "fit"), { sw: 1120, sh: 112, x: 1140, y: 0 });
  assert.deepEqual(place(1000, 100, 3400, 112, "crop"), { sw: 3400, sh: 340, x: 0, y: -114 });
});

test("spec link round-trips and rejects junk", () => {
  const enc = encodeSpec(spec);
  assert.ok(/^[A-Za-z0-9_-]+$/.test(enc));
  assert.deepEqual(decodeSpec(enc), spec);
  assert.throws(() => validateSpec({ v: 1, venues: [] }), /no venues/);
  assert.throws(() => validateSpec({ v: 1, venues: [{ id: "a", name: "A", sports: [{ name: "X", tag: "X" }], boards: [{ id: "b", name: "B", w: 0, h: 5 }] }] }), /bad name or size/);
  assert.equal(validateSpec({ ...SPEC, sendTo: "not an email" }).sendTo, "");
});

test("change sheet and CSV", () => {
  const game = { venue: "Test Arena", sport: "Men's Basketball", date: "2026-11-22", opponent: "NJIT", sender: "Elise" };
  const rows = [
    { sponsor: "Wayne Roofing", change: "add", seconds: 30, plays: 3, note: "", files: [
      { board: "Baseline", out: "Wayne Roofing_Basketball_Baseline LED_7392x168.mp4", source: "WR.mp4", fixes: "enlarged to 154%", status: "ready" },
      { board: "Entry", out: "", source: "WR entry.psd", fixes: "", status: "new_art", reason: "Not a file the boards can play" }] },
    { sponsor: "Connection", change: "remove", seconds: null, plays: 1, note: "=cmd", files: [] },
  ];
  const sheet = changeSheet(game, rows);
  assert.match(sheet, /ADD {5}Wayne Roofing.*:30 {2}x3 in loop.*Baseline/);
  assert.match(sheet, /REMOVE {2}Connection.*all boards/);
  assert.match(sheet, /NEEDS NEW ART/);
  const csv = changeCsv(game, rows);
  assert.match(csv, /'=cmd/); // spreadsheet formula injection blocked
  assert.equal(csv.split("\r\n").length, 4);
  assert.equal(packageName(game), "Men's Basketball 2026-11-22 vs NJIT - LED changes");
});

// ---------- real files: MP4/MOV parsing against ffprobe's answer ----------
const dir = mkdtempSync(join(tmpdir(), "sd-test-"));
const ff = (...a) => execFileSync("ffmpeg", ["-v", "error", "-y", ...a]);
const reader = (path) => {
  const fd = openSync(path, "r");
  const size = fstatSync(fd).size;
  return { size, close: () => closeSync(fd), read: async (o, n) => { const b = Buffer.alloc(Math.min(n, size - o)); readSync(fd, b, 0, b.length, o); return new Uint8Array(b); } };
};

test("MP4 (moov at the end) with sound: size, length, fps, codec", async () => {
  const p = join(dir, "a.mp4");
  ff("-f", "lavfi", "-i", "testsrc=size=2246x74:rate=30000/1001:duration=3.03", "-f", "lavfi", "-i", "sine=duration=3",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", p);
  const r = reader(p);
  const f = await probeMp4(r.read, r.size);
  r.close();
  assert.equal(f.w, 2246); assert.equal(f.h, 74);
  assert.equal(f.codec, "h264"); assert.equal(f.hasAudio, true);
  assert.ok(Math.abs(f.fps - 29.97) < 0.01, `fps ${f.fps}`);
  assert.ok(f.duration > 2.9 && f.duration < 3.1, `duration ${f.duration}`);
});

test("MOV ProRes, faststart MP4, and a non-video", async () => {
  const mov = join(dir, "b.mov");
  ff("-f", "lavfi", "-i", "testsrc=size=512x192:rate=30:duration=2", "-c:v", "prores_ks", mov);
  let r = reader(mov);
  let f = await probeMp4(r.read, r.size); r.close();
  assert.equal(f.codec, "prores"); assert.equal(f.w, 512); assert.equal(f.fps, 30); assert.equal(f.duration, 2); assert.equal(f.hasAudio, false);
  const fast = join(dir, "c.mp4");
  ff("-f", "lavfi", "-i", "testsrc=size=7392x168:rate=30:duration=1", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-movflags", "+faststart", fast);
  r = reader(fast); f = await probeMp4(r.read, r.size); r.close();
  assert.equal(f.w, 7392); assert.equal(f.h, 168); assert.equal(f.frames, 30);
  const png = join(dir, "d.png");
  ff("-f", "lavfi", "-i", "color=c=red:size=40x20", "-frames:v", "1", png);
  r = reader(png); f = await probeMp4(r.read, r.size); r.close();
  assert.ok(f.error);
});

test("PNG and JPEG headers: alpha and CMYK", () => {
  const rgba = join(dir, "e.png");
  ff("-f", "lavfi", "-i", "color=c=red@0.5:size=40x20,format=rgba", "-frames:v", "1", rgba);
  const h1 = stillHeader(new Uint8Array(readFileSync(rgba)));
  assert.deepEqual([h1.format, h1.w, h1.h, h1.mayHaveAlpha], ["png", 40, 20, true]);
  const jpg = join(dir, "f.jpg");
  ff("-f", "lavfi", "-i", "color=c=blue:size=64x32", "-frames:v", "1", jpg);
  const h2 = stillHeader(new Uint8Array(readFileSync(jpg)));
  assert.deepEqual([h2.format, h2.w, h2.h, h2.cmyk], ["jpeg", 64, 32, false]);
  assert.equal(stillHeader(new Uint8Array([1, 2, 3, 4])), null);
});

test("creative tag after the size is kept", async () => {
  const { guessVariant } = await import("../js/qc.js");
  assert.equal(guessVariant("Saiph_Football_West Ribbon LED_4616x112_Bandanna.png"), "Bandanna");
  assert.equal(guessVariant("Coke_Basketball_Middle Court LED_1920x192_NEW 1.mp4"), "NEW 1");
  assert.equal(guessVariant("AVO_Football_East Ribbon LED_3400x112.mp4"), "");
});

test("a shared game survives the link and is cleaned on the way in", async () => {
  const { encodeGame, decodeGame } = await import("../js/spec.js");
  const game = { venue: "v1", sportIx: 0, date: "2027-01-10", opponent: "Test U",
    sponsors: [{ name: "Acme Health", change: "update", seconds: 30, plays: 2, tag: "", note: "new spot" }, { name: "Zed", change: "none", seconds: 15, plays: 1 }],
    order: ["Zed", "Acme Health", "Acme Health"] };
  const a = encodeGame(game);
  const g = decodeGame(a);
  assert.equal(g.opponent, "Test U");
  assert.deepEqual(g.order, ["Zed", "Acme Health", "Acme Health"]);
  assert.equal(g.sponsors[0].plays, 2);
  assert.equal(decodeGame(encodeGame(game)).id, g.id);
  assert.notEqual(decodeGame(encodeGame({ ...game, opponent: "Other" })).id, g.id);
  assert.throws(() => decodeGame("not-a-game"), /damaged/);
});
