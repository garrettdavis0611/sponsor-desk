// Sponsor Desk for agencies: drop a game's sponsor files, see what's wrong, fix it,
// and download a build-ready package for the board operator. Runs entirely in the browser.
import { probe, posterFrame } from "./probe.js";
import { check, status as statusOf, autoPlan, place, playSeconds, guessSponsor, guessVariant, extOf, UNFIXABLE } from "./qc.js";
import { decodeSpec, encodeSpec, validateSpec, boardsFor, readyName, encodeGame, decodeGame } from "./spec.js";
import { fixStill, fixVideo } from "./fix.js";
import { changeSheet, changeCsv, zip, packageName, shortDate, prettyDate, CHANGE_WORDS } from "./pack.js";
import { syncOrder, move, timeline, clock, orderText, boardPlaylist } from "./order.js";
import { saveGame, loadGame, listGames, deleteGame } from "./games.js";
import { loopPdf } from "./pdf.js";

const $ = (id) => document.getElementById(id);

// Tiny element builder. Text is always set as text, never parsed as HTML.
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "style") el.style.cssText = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}

const px = (w, hh) => `${w}×${hh}`;
const secs = (s) => (s == null ? "–" : Number.isInteger(s) ? `${s} s` : `${s.toFixed(2)} s`);

// ---------------------------------------------------------------- state
let spec = null;
let venueId = null;
const work = {}; // per venue: { sportIx, date, opponent, files: [], sponsors: Map, selected, downloaded }
let nextId = 1;

const venue = () => spec.venues.find((v) => v.id === venueId);
const W = () => work[venueId];
const sport = () => venue().sports[W().sportIx] || venue().sports[0];
const boards = () => boardsFor(venue(), sport().tag);

function workFor(id) {
  if (!work[id]) work[id] = freshWork();
  return work[id];
}

function freshWork() {
  return { sportIx: 0, date: "", opponent: "", files: [], sponsors: new Map(), selected: null, downloaded: false,
    view: "files", order: [], gameId: null, savedKeys: new Set(), savedAt: null, sharedId: null };
}

function sponsorMeta(name) {
  const s = W().sponsors;
  if (!s.has(name)) s.set(name, { change: "update", seconds: null, plays: 1, tag: "", note: "" });
  return s.get(name);
}

// ---------------------------------------------------------------- spec loading
let sharedGame = null;
let shareError = "";
function loadSpec() {
  const params = new URLSearchParams(location.hash.slice(1));
  const fromLink = params.get("s");
  try {
    if (fromLink) {
      spec = decodeSpec(fromLink);
      localStorage.setItem("sd_spec", fromLink);
    } else if (localStorage.getItem("sd_spec")) {
      spec = decodeSpec(localStorage.getItem("sd_spec"));
    }
  } catch (e) {
    spec = null;
    $("nolink-error").textContent = `That link didn't open: ${e.message}. Ask for a fresh link.`;
  }
  if (!spec) {
    $("nolink").hidden = false;
    $("open-boards").hidden = true;
    return false;
  }
  sharedGame = null;
  if (params.get("g")) {
    try { sharedGame = decodeGame(params.get("g")); } catch (e) { shareError = `This link's game didn't open: ${e.message}. Ask for a fresh link.`; }
  }
  const want = (sharedGame && sharedGame.venue) || params.get("v") || localStorage.getItem("sd_venue");
  venueId = spec.venues.some((v) => v.id === want) ? want : spec.venues[0].id;
  return true;
}

function writeHash() {
  const enc = encodeSpec(spec);
  localStorage.setItem("sd_spec", enc);
  localStorage.setItem("sd_venue", venueId);
  history.replaceState(null, "", `#s=${enc}&v=${encodeURIComponent(venueId)}`);
}

// ---------------------------------------------------------------- files in
async function addFiles(list) {
  const files = [...list].filter((f) => !/^\.|^Thumbs\.db$|desktop\.ini$/i.test(f.name) && f.size > 0);
  if (!files.length) return;
  const w = W();
  const items = files.map((file) => {
    const sponsor = guessSponsor(file.name);
    sponsorMeta(sponsor);
    return { id: nextId++, file, name: file.name, variant: guessVariant(file.name), kind: null, facts: null, sponsor, assigned: null,
      board: null, findings: [], status: "checking", result: null, busy: null, poster: null };
  });
  w.files.push(...items);
  w.downloaded = false;
  if (!w.selected) w.selected = items[0].id;
  render();
  for (const it of items) {
    it.facts = await probe(it.file);
    it.kind = it.facts.kind;
    recheck(it);
    renderSoon();
  }
  const meta = new Set(items.map((i) => i.sponsor));
  for (const name of meta) defaultSeconds(name);
  toast(`${items.length} file${items.length === 1 ? "" : "s"} checked`);
  render();
}

function recheck(it) {
  if (!it.facts) return;
  const { board, findings } = check(it.name, it.facts, boards(), it.assigned);
  it.board = board;
  it.findings = findings;
  it.status = statusOf(findings);
  // A fix stays valid only for the board it was built for.
  if (it.result && !(board && it.result.boardId === board.id && it.result.w === board.w && it.result.h === board.h)) it.result = null;
  if (it.result) it.status = "fixed";
}

function defaultSeconds(name) {
  const m = sponsorMeta(name);
  if (m.seconds != null) return;
  const vids = W().files.filter((f) => f.sponsor === name && f.kind === "video" && f.facts?.duration);
  if (vids.length) m.seconds = Math.max(1, Math.floor(vids[0].facts.duration + 0.02));
  else if (W().files.some((f) => f.sponsor === name)) m.seconds = 30;
}

// Folder drops: walk directories.
async function filesFromDrop(dt) {
  const entries = [...(dt.items || [])].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...dt.files];
  const out = [];
  const walk = async (entry) => {
    if (entry.isFile) out.push(await new Promise((ok, bad) => entry.file(ok, bad)));
    else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((ok, bad) => reader.readEntries(ok, bad));
        if (!batch.length) break;
        for (const e of batch) await walk(e);
      }
    }
  };
  for (const e of entries) await walk(e);
  return out;
}

// ---------------------------------------------------------------- fixing
function describeOps(it, ops, board) {
  const out = [];
  const f = it.facts;
  if (!it.board || it.board.id !== board.id) out.push(`filed on ${board.name}`);
  if (ops.size === "fit") {
    const same = Math.abs((f.w / f.h) / (board.w / board.h) - 1) <= 0.01;
    if (same) out.push(`${f.w < board.w ? "enlarged" : "shrunk"} to ${Math.round((board.w / f.w) * 100)}%`);
    else out.push("fitted whole, gaps filled with the background colour");
  } else if (ops.size === "crop") out.push("filled the board, edges trimmed");
  else if (ops.size === "stretch") out.push("stretched to fill");
  if (ops.wholeSeconds) out.push(`trimmed to ${playSeconds(f, ops)} s`);
  if (it.kind === "video" && ops.convert) out.push(`converted to H.264 ${Math.round(board.fps || f.fps || 30)} fps`);
  if (it.kind === "still" && it.findings.some((x) => x.code === "cmyk")) out.push("converted to screen colours");
  if (it.kind === "still" && it.findings.some((x) => x.code === "transparency")) out.push("see-through areas filled");
  return out;
}

function planFor(it) {
  if (!it.facts || it.facts.error) return null;
  return autoPlan(it.facts, it.findings, it.board);
}

async function buildFix(it, boardId, ops) {
  const board = boards().find((b) => b.id === boardId);
  if (!board) return;
  if (!it.board || it.board.id !== board.id) { it.assigned = board.id; it.autoAssigned = true; }
  it.busy = { p: 0, text: it.kind === "video" ? "Waiting for the video fixer…" : "Building…" };
  render();
  try {
    const blob = it.kind === "video"
      ? await fixVideo(it.file, it.facts, board, { ...ops, convert: true }, {
          onProgress: (p) => { it.busy = { ...it.busy, p }; renderBusy(it); },
          onStatus: (text) => { it.busy = { ...it.busy, text }; renderBusy(it); },
        })
      : await fixStill(it.file, board, { ...ops, flatten: true });
    const fixes = describeOps(it, ops, board);
    if (it.result?.url) URL.revokeObjectURL(it.result.url);
    it.result = { blob, ops, boardId: board.id, w: board.w, h: board.h, fixes, poster: null,
      seconds: it.kind === "video" ? playSeconds(it.facts, ops) : null };
    recheck(it);
    it.status = "fixed";
  } catch (e) {
    toast(`${it.name}: ${e.message || "the fix failed"}`, true);
  } finally {
    it.busy = null;
    W().downloaded = false;
    render();
  }
}

function undoFix(it) {
  if (it.autoAssigned) { it.assigned = null; it.autoAssigned = false; }
  it.result = null;
  recheck(it);
  render();
}

async function fixAll() {
  const todo = W().files.filter((f) => f.status === "fix" && !f.busy && W().sponsors.get(f.sponsor)?.change !== "remove");
  if (!todo.length) return toast("Nothing left that Auto-fix can do");
  const btn = $("fix-all");
  btn.disabled = true;
  // Stills first: they take a moment; videos queue behind one another.
  todo.sort((a, b) => (a.kind === "still" ? 0 : 1) - (b.kind === "still" ? 0 : 1));
  for (const it of todo) {
    const plan = planFor(it);
    if (plan?.board) await buildFix(it, plan.board, plan.ops);
  }
  btn.disabled = false;
  toast(`Fixed ${todo.filter((t) => t.result).length} of ${todo.length}`);
}

// ---------------------------------------------------------------- sponsor checks
function sponsorRows() {
  const w = W();
  const names = new Set([...w.sponsors.keys()]);
  return [...names].sort((a, b) => a.localeCompare(b)).map((name) => {
    const meta = w.sponsors.get(name);
    const files = w.files.filter((f) => f.sponsor === name);
    return { name, meta, files, issues: sponsorIssues(name, meta, files) };
  });
}

function fileSeconds(f) {
  if (f.kind !== "video" || !f.facts?.duration) return null;
  return f.result ? f.result.seconds : playSeconds(f.facts, {});
}

function sponsorIssues(name, meta, files) {
  const out = [];
  if (meta.change === "remove") {
    if (files.length) out.push({ level: "info", text: "Files are left out of the package for a removal." });
    return out;
  }
  if (!files.length) out.push({ level: "warn", text: "No files yet. Drop this sponsor's files in, or set it to Remove." });
  const timed = files.filter((f) => f.board && fileSeconds(f) != null);
  const lengths = [...new Set(timed.map((f) => Math.round(fileSeconds(f) * 50) / 50))];
  if (lengths.length > 1) {
    out.push({ level: "warn", text: `Lengths don't match: ${timed.map((f) => `${f.board.name} ${secs(fileSeconds(f))}`).join(", ")}. ` +
      "Every board runs this sponsor at the same time, so the spots need the same length." });
  } else if (lengths.length === 1 && meta.seconds && Math.abs(lengths[0] - meta.seconds) > 0.02) {
    out.push({ level: "warn", text: `The video runs ${secs(lengths[0])} but the length is set to :${meta.seconds}. Change one so they match.` });
  }
  const placed = new Map();
  for (const f of files) if (f.board) placed.set(f.board.id, (placed.get(f.board.id) || 0) + 1);
  for (const [id, n] of placed) if (n > 1) out.push({ level: "info", text: `${n} files for ${boards().find((b) => b.id === id)?.name}. All of them go in the package.` });
  return out;
}

// ---------------------------------------------------------------- render
let renderQueued = false;
function renderSoon() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
}

function render() {
  if (!spec) return;
  $("school").textContent = spec.school;
  renderVenueTabs();
  $("venue-page").hidden = false;
  renderBoardsStrip();
  renderGame();
  const w = W();
  w.order = syncOrder(w.order, w.sponsors);
  for (const b of $("views").querySelectorAll("button[data-view]")) b.classList.toggle("on", b.dataset.view === w.view);
  $("order-count").textContent = w.order.length || "";
  $("v-files").hidden = w.view !== "files";
  $("v-order").hidden = w.view !== "order";
  $("v-games").hidden = w.view !== "games";
  if (w.view === "files") { renderSponsors(); renderInspector(); }
  if (w.view === "order") renderOrder();
  if (w.view === "games") renderGames();
  renderBar();
  scheduleSave();
}

function renderVenueTabs() {
  const nav = $("venues");
  nav.replaceChildren(...spec.venues.map((v) => h("button", {
    type: "button", class: v.id === venueId ? "on" : "", "aria-current": v.id === venueId ? "page" : null,
    onclick: () => { venueId = v.id; workFor(v.id); writeHash(); $("saved-note").textContent = ""; render(); refreshGameCount(); resumeLatest(); },
  }, v.name, workFor(v.id).files.length ? h("span", { class: "count" }, workFor(v.id).files.length) : null)));
}

function renderBoardsStrip() {
  const bs = boards();
  const maxRatio = Math.max(...bs.map((b) => b.w / b.h));
  $("boards-strip").replaceChildren(
    h("div", { class: "strip-head" }, h("h2", {}, venue().name), h("span", { class: "hint" },
      `${bs.length} board${bs.length === 1 ? "" : "s"} for ${sport().name}. Files are matched by these exact pixel sizes.`)),
    h("div", { class: "strip" }, bs.map((b) => {
      const ratio = b.w / b.h;
      const width = Math.max(18, Math.round((Math.log(ratio + 1) / Math.log(maxRatio + 1)) * 180));
      return h("div", { class: "bspec" },
        h("div", { class: "bshape", style: `width:${width}px;height:${Math.max(6, Math.min(40, Math.round(width / ratio)))}px` }),
        h("b", {}, b.name), h("span", { class: "mono" }, px(b.w, b.h)),
        b.accepts !== "any" ? h("span", { class: "tag" }, b.accepts === "video" ? "video only" : "stills only") : null);
    })));
}

function renderGame() {
  const w = W();
  const sel = $("g-sport");
  sel.replaceChildren(...venue().sports.map((s, i) => h("option", { value: i, selected: i === w.sportIx }, s.name)));
  sel.disabled = venue().sports.length < 2;
  $("g-date").value = w.date;
  $("g-opp").value = w.opponent;
  $("g-sender").value = localStorage.getItem("sd_sender") || "";
}

const CHIP = {
  checking: ["checking", "Checking…"], ready: ["ready", "Ready"], fixed: ["fixed", "Fixed"],
  fix: ["fix", "Needs a fix"], ask: ["ask", "Pick a board"], new_art: ["bad", "Needs new art"],
};

function cellFor(f) {
  const [cls, label] = f.busy ? ["busy", f.busy.p ? `${Math.round(f.busy.p * 100)}%` : "Working…"] : CHIP[f.status] || CHIP.checking;
  const len = fileSeconds(f);
  return h("button", {
    type: "button", class: `chip ${cls}${W().selected === f.id ? " sel" : ""}${!f.board ? " guess" : ""}`,
    title: f.name, "data-file": f.id, onclick: () => { W().selected = f.id; render(); },
  }, h("i"), h("span", { class: "chip-l" }, label), len != null ? h("span", { class: "chip-s mono" }, secs(len)) : f.kind === "still" ? h("span", { class: "chip-s mono" }, "still") : null);
}

function renderSponsors() {
  const w = W();
  const bs = boards();
  const root = $("sponsors");
  $("drop").classList.toggle("compact", w.files.length > 0 || w.sponsors.size > 0);
  $("clear-all").hidden = !w.files.length && !w.sponsors.size;
  if (!w.sponsors.size) { root.replaceChildren(); return; }
  const cols = `grid-template-columns: repeat(${bs.length + 1}, minmax(${bs.length > 5 ? 62 : 86}px, 1fr))`;
  const head = h("div", { class: "mx-head", style: cols },
    bs.map((b) => h("div", { class: "mx-col" }, h("b", {}, b.name), h("span", { class: "mono" }, px(b.w, b.h)))),
    h("div", { class: "mx-col other" }, h("b", {}, "No match"), h("span", {}, "wrong size")));
  const cards = sponsorRows().map(({ name, meta, files, issues }) => {
    const removing = meta.change === "remove";
    const cells = bs.map((b) => {
      const here = files.filter((f) => (f.board || null)?.id === b.id);
      return h("div", { class: "mx-cell" }, here.length ? here.map(cellFor) : h("span", { class: "none" }, removing ? "" : "–"));
    });
    const loose = files.filter((f) => !f.board);
    cells.push(h("div", { class: "mx-cell other" }, loose.length ? loose.map(cellFor) : h("span", { class: "none" }, "")));
    return h("article", { class: `sp${removing ? " removing" : ""}` },
      h("div", { class: "sp-head" },
        h("input", { class: "sp-name", value: name, "aria-label": "Sponsor name", maxlength: 60,
          onchange: (e) => renameSponsor(name, e.target.value) }),
        h("label", { class: "inl" }, "Change",
          h("select", { onchange: (e) => { meta.change = e.target.value; W().downloaded = false; render(); } },
            [["add", "Add to loop"], ["update", "New art"], ["remove", "Remove from loop"], ["none", "No change, check only"]]
              .map(([v, t]) => h("option", { value: v, selected: meta.change === v }, t)))),
        removing ? null : h("label", { class: "inl" }, "Length",
          h("span", { class: "pre" }, ":"), h("input", { type: "number", min: 1, max: 600, value: meta.seconds ?? "", class: "n2",
            "aria-label": "Seconds per play", onchange: (e) => { meta.seconds = clampInt(e.target.value, 1, 600); render(); } })),
        removing ? null : h("label", { class: "inl" }, "Plays per loop",
          h("input", { type: "number", min: 1, max: 20, value: meta.plays, class: "n1",
            onchange: (e) => { meta.plays = clampInt(e.target.value, 1, 20) || 1; render(); } })),
        removing ? null : h("label", { class: "inl" }, "Version",
          h("input", { type: "text", value: meta.tag, maxlength: 24, placeholder: "optional", class: "tagin",
            title: "Added to the file names, e.g. Bandanna or Holiday. Left blank, a tag in the delivered filename is kept.", onchange: (e) => { meta.tag = e.target.value; scheduleSave(); } })),
        h("label", { class: "inl grow" }, "Note",
          h("input", { type: "text", value: meta.note, maxlength: 200, placeholder: removing ? "e.g. contract ended" : "anything the operator should know",
            onchange: (e) => { meta.note = e.target.value; scheduleSave(); } })),
        h("button", { class: "btn quiet small danger del", type: "button", title: files.length ? `Delete ${name} and its files` : `Delete ${name}`,
          "aria-label": `Delete ${name}`, onclick: () => deleteSponsor(name) }, "Delete")),
      removing ? h("div", { class: "sp-remove" }, `${name} comes out of the ${sport().name} loop on every board.`) : h("div", { class: "mx-row", style: cols }, cells),
      issues.length ? h("ul", { class: "sp-issues" }, issues.map((i) => h("li", { class: i.level }, i.text))) : null);
  });
  root.replaceChildren(h("div", { class: bs.length > 5 ? "mx dense" : "mx" }, head, ...cards));
}

function clampInt(v, lo, hi) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= lo && n <= hi ? n : null;
}

function renameSponsor(from, to) {
  to = (to || "").replace(/[\\/:*?"<>|]+/g, " ").trim();
  if (!to || to === from) return render();
  const w = W();
  const meta = w.sponsors.get(from);
  if (w.sponsors.has(to)) {
    const keep = w.sponsors.get(to);
    if (keep.seconds == null) keep.seconds = meta.seconds;
  } else w.sponsors.set(to, meta);
  w.sponsors.delete(from);
  for (const f of w.files) if (f.sponsor === from) f.sponsor = to;
  w.order = w.order.map((x) => (x.sponsor === from ? { sponsor: to } : x));
  render();
}

// ---------------------------------------------------------------- inspector
function renderInspector() {
  const w = W();
  const root = $("inspector");
  const it = w.files.find((f) => f.id === w.selected);
  if (!it) {
    root.replaceChildren(h("div", { class: "ins-empty" },
      h("h3", {}, "Nothing selected"),
      h("p", { class: "hint" }, w.files.length ? "Pick a file on the left to see what's wrong with it and fix it." :
        "Drop this game's sponsor files on the left. Each one is checked against the boards above.")));
    return;
  }
  const bs = boards();
  const f = it.facts || {};
  const plan = it.status === "fix" ? planFor(it) : null;
  const shownBoard = it.board || bs.find((b) => b.id === (it.result?.boardId || plan?.board || it.findings.find((x) => x.suggest)?.suggest));
  const blocks = [];

  blocks.push(h("div", { class: "ins-head" },
    h("div", { class: "ins-file mono", title: it.name }, it.name),
    h("div", { class: "ins-sub" }, `${it.sponsor} · `, shownBoard ? `${shownBoard.name} ${px(shownBoard.w, shownBoard.h)}` : "no board yet")));

  if (shownBoard && f.w) blocks.push(previewBlock(it, shownBoard, plan));

  if (f.w) {
    blocks.push(h("dl", { class: "facts" },
      h("dt", {}, "Delivered"), h("dd", { class: "mono" }, `${px(f.w, f.h)} ${it.kind}`),
      it.kind === "video" ? [h("dt", {}, "Length"), h("dd", { class: "mono" }, secs(f.duration)),
        h("dt", {}, "Frame rate"), h("dd", { class: "mono" }, f.fps ? `${+f.fps.toFixed(3)} fps` : "–"),
        h("dt", {}, "Format"), h("dd", { class: "mono" }, `${String(f.codec || "?").toUpperCase()}${f.hasAudio ? " + sound" : ""}`)] : null,
      h("dt", {}, "File size"), h("dd", { class: "mono" }, `${(it.file.size / 1048576).toFixed(1)} MB`)));
  }

  const problems = it.findings.filter((x) => x.level !== "info" && x.level !== "ask");
  const notes = it.findings.filter((x) => x.level === "info");
  if (it.status !== "checking" && it.status !== "ask") {
    blocks.push(h("div", { class: "ins-sec" }, h("h4", {}, !problems.length ? "Checks" : it.result ? "What was wrong (now fixed)" : "What's wrong"),
      problems.length ? h("ul", { class: "issues" }, problems.map((x) => h("li", { class: x.level },
        h("b", {}, x.title), h("span", {}, x.msg)))) : h("p", { class: "ok-line" }, "Right size, right format. Nothing to fix."),
      notes.length ? h("ul", { class: "issues notes" }, notes.map((x) => h("li", { class: "info" }, h("b", {}, x.title), h("span", {}, x.msg)))) : null));
  }

  blocks.push(actionBlock(it, plan, bs));

  blocks.push(h("div", { class: "ins-sec ins-move" },
    h("label", { class: "f" }, h("span", {}, "Board"),
      h("select", { onchange: (e) => { it.assigned = e.target.value || null; it.result = null; recheck(it); render(); } },
        h("option", { value: "" }, "Match by size (automatic)"),
        bs.map((b) => h("option", { value: b.id, selected: it.assigned === b.id }, `${b.name} ${px(b.w, b.h)}`)))),
    h("label", { class: "f" }, h("span", {}, "Sponsor"),
      h("input", { list: "sponsor-list", value: it.sponsor, maxlength: 60, onchange: (e) => moveToSponsor(it, e.target.value) }),
      h("datalist", { id: "sponsor-list" }, [...W().sponsors.keys()].map((n) => h("option", { value: n })))),
    h("button", { class: "btn small danger-solid", type: "button", onclick: () => removeFile(it), title: "Delete key works too" }, "Delete this file")));

  root.replaceChildren(...blocks);
  drawPreviews(it, shownBoard, plan);
}

function moveToSponsor(it, name) {
  name = (name || "").replace(/[\\/:*?"<>|]+/g, " ").trim();
  if (!name) return render();
  const old = it.sponsor;
  sponsorMeta(name);
  it.sponsor = name;
  defaultSeconds(name);
  if (!W().files.some((f) => f.sponsor === old) && W().sponsors.get(old)?.change !== "remove") W().sponsors.delete(old);
  render();
}

function removeFile(it) {
  const w = W();
  const at = w.files.indexOf(it);
  w.files = w.files.filter((f) => f !== it);
  // The sponsor stays (and keeps its loop spots) so the order isn't lost; it just has no new file now.
  const next = w.files[Math.min(at, w.files.length - 1)];
  w.selected = next?.id || null;
  w.downloaded = false;
  render();
  toast(`Deleted ${it.name}`);
}

function deleteSponsor(name) {
  const w = W();
  const n = w.files.filter((f) => f.sponsor === name).length;
  if (n && !confirm(`Delete ${name} and its ${n} file${n === 1 ? "" : "s"}? It also comes out of the loop order.`)) return;
  w.files = w.files.filter((f) => f.sponsor !== name);
  w.sponsors.delete(name);
  if (!w.files.some((f) => f.id === w.selected)) w.selected = w.files[0]?.id || null;
  w.downloaded = false;
  render();
  toast(`Deleted ${name}`);
}

function deleteAllFiles() {
  const w = W();
  if (!w.files.length && !w.sponsors.size) return;
  if (!confirm(`Delete all ${w.files.length} files and ${w.sponsors.size} sponsors from this game? The loop order is cleared too.`)) return;
  w.files = []; w.sponsors = new Map(); w.order = []; w.selected = null; w.downloaded = false;
  render();
  toast("Cleared this game's files");
}

// Take one spot out of the loop. The last spot of a sponsor takes the sponsor out.
function deleteSpot(i) {
  const w = W();
  const name = w.order[i]?.sponsor;
  const m = w.sponsors.get(name);
  if (!m) return;
  if (m.plays > 1) {
    w.order = w.order.filter((_, k) => k !== i);
    m.plays -= 1;
    render();
    return toast(`${name} now plays ${m.plays}x per loop`);
  }
  deleteSponsor(name);
}

function actionBlock(it, plan, bs) {
  if (it.status === "checking") return h("div", { class: "act" }, h("p", { class: "hint" }, "Checking…"));
  if (it.busy) {
    return h("div", { class: "act busy", id: `busy-${it.id}` },
      h("div", { class: "busy-text" }, it.busy.text),
      h("div", { class: "meter" }, h("i", { style: `width:${Math.round((it.busy.p || 0) * 100)}%` })),
      h("p", { class: "hint" }, it.kind === "video" ? "Videos are rebuilt right here in your browser. A long, wide spot can take a minute or two." : ""));
  }
  if (it.status === "new_art") {
    const why = it.findings.find((x) => UNFIXABLE.has(x.code));
    return h("div", { class: "act bad" }, h("h4", {}, "Can't be fixed here"),
      h("p", {}, why ? why.msg : "Ask the sponsor for a new file."),
      h("p", { class: "hint" }, "It goes in the 03_NEEDS NEW ART folder of the package so nobody builds it by mistake."));
  }
  if (it.status === "ask") {
    const ask = it.findings.find((x) => x.level === "ask");
    return h("div", { class: "act ask" }, h("h4", {}, ask.title), h("p", {}, ask.msg),
      h("div", { class: "btn-row" }, ask.choices.map((id) => {
        const b = bs.find((x) => x.id === id);
        return h("button", { class: "btn primary", type: "button", onclick: () => { it.assigned = id; recheck(it); render(); } }, b.name);
      })));
  }
  const sponsorRemoving = W().sponsors.get(it.sponsor)?.change === "remove";
  if (it.status === "ready") {
    const b = it.board;
    return h("div", { class: "act ok" }, h("h4", {}, "Ready as delivered"),
      h("p", {}, "It goes in the package as ", h("span", { class: "mono" }, readyName(it.sponsor, sport().tag, b, normExt(it.name), sponsorMeta(it.sponsor).tag || it.variant))),
      sponsorRemoving ? h("p", { class: "hint" }, "This sponsor is set to Remove, so the file is left out.")
        : h("div", { class: "btn-row" }, h("button", { class: "btn", type: "button", onclick: () => { const f = readyFile(it); if (f) saveBlob(f.blob, f.name); } }, "Download this file")));
  }
  if (it.status === "fixed") {
    const b = bs.find((x) => x.id === it.result.boardId);
    return h("div", { class: "act ok" }, h("h4", {}, "Fixed copy ready"),
      h("ul", { class: "did" }, it.result.fixes.map((t) => h("li", {}, t))),
      h("p", {}, "Goes in the package as ", h("span", { class: "mono" }, readyName(it.sponsor, sport().tag, b, it.kind === "video" ? "mp4" : "png", sponsorMeta(it.sponsor).tag || it.variant))),
      h("div", { class: "btn-row" },
        h("button", { class: "btn", type: "button", onclick: () => openManual(it) }, "Change the fix"),
        sponsorRemoving ? null : h("button", { class: "btn primary", type: "button", onclick: () => { const f = readyFile(it); if (f) saveBlob(f.blob, f.name); } }, "Download this file"),
        h("button", { class: "btn quiet", type: "button", onclick: () => undoFix(it) }, "Undo fix"),
        h("button", { class: "btn quiet", type: "button", onclick: () => openBlob(it.result.blob) }, "Open full size")));
  }
  // needs a fix
  const target = bs.find((b) => b.id === plan?.board);
  const manual = it.manual;
  const autoText = target ? describeOps(it, plan.ops, target) : [];
  const box = h("div", { class: "act fix" },
    h("h4", {}, "Auto-fix will"),
    h("ul", { class: "did" }, (autoText.length ? autoText : ["convert it so every board plays it"]).map((t) => h("li", {}, t))),
    h("div", { class: "btn-row" },
      h("button", { class: "btn primary", type: "button", disabled: !target, onclick: () => buildFix(it, plan.board, plan.ops) }, "Auto-fix"),
      h("button", { class: "btn", type: "button", onclick: () => openManual(it) }, manual ? "Hide my options" : "Fix it myself")));
  if (manual) box.append(manualPanel(it, plan, bs));
  return box;
}

function openManual(it) {
  if (it.status === "fixed") {
    it.manual = { size: it.result.ops.size || "fit", wholeSeconds: !!it.result.ops.wholeSeconds, board: it.result.boardId };
    it.result = null;
    recheck(it);
  } else {
    const plan = planFor(it);
    it.manual = it.manual ? null : { size: plan?.ops.size || null, wholeSeconds: !!plan?.ops.wholeSeconds, board: plan?.board };
  }
  render();
}

function manualPanel(it, plan, bs) {
  const m = it.manual;
  const board = bs.find((b) => b.id === m.board) || bs[0];
  const f = it.facts;
  const needsSize = f.w !== board.w || f.h !== board.h;
  const sameShape = Math.abs((f.w / f.h) / (board.w / board.h) - 1) <= 0.01;
  const panel = h("div", { class: "manual" });
  panel.append(h("label", { class: "f" }, h("span", {}, "Put it on"),
    h("select", { onchange: (e) => { m.board = e.target.value; render(); } },
      bs.map((b) => h("option", { value: b.id, selected: b.id === board.id }, `${b.name} ${px(b.w, b.h)}`)))));
  if (needsSize && !sameShape) {
    if (!m.size) m.size = "fit";
    const modes = [["fit", "Fit the whole art", "Nothing cut off. Gaps get the background colour."],
      ["crop", "Fill and trim", "Fills the board. The edges that don't fit are cut."],
      ["stretch", "Stretch", "Fills the board by squashing the art. Use with care."]];
    panel.append(h("div", { class: "modes", role: "radiogroup", "aria-label": "How to resize" }, modes.map(([v, t, d]) =>
      h("button", { type: "button", role: "radio", "aria-checked": m.size === v ? "true" : "false", class: `mode${m.size === v ? " on" : ""}`,
        onclick: () => { m.size = v; render(); } },
        h("canvas", { class: "mini", "data-mode": v, width: 220, height: 40 }), h("b", {}, t), h("span", {}, d)))));
  } else if (needsSize) {
    m.size = "fit";
    panel.append(h("p", { class: "hint" }, `Same shape as ${board.name}, so it's simply scaled to ${px(board.w, board.h)}.`));
  } else m.size = null;
  if (it.kind === "video" && f.duration && Math.abs(f.duration - Math.round(f.duration)) > 0.02) {
    panel.append(h("label", { class: "check" }, h("input", { type: "checkbox", checked: m.wholeSeconds, onchange: (e) => { m.wholeSeconds = e.target.checked; } }),
      ` Trim to ${Math.floor(f.duration + 0.02)} s (whole seconds keep the boards in sync)`));
  }
  panel.append(h("button", { class: "btn primary", type: "button", onclick: () => {
    const ops = { size: m.size || undefined, wholeSeconds: m.wholeSeconds };
    it.manual = null;
    buildFix(it, board.id, ops);
  } }, "Build fixed copy"));
  return panel;
}

function normExt(name) {
  const e = extOf(name);
  return e === "jpeg" ? "jpg" : e === "m4v" ? "mp4" : e;
}

function openBlob(blob) {
  const url = URL.createObjectURL(blob);
  window.open(url, "_blank", "noopener");
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// ---------------------------------------------------------------- previews
function previewBlock(it, board, plan) {
  const ratio = board.w / board.h;
  return h("div", { class: "ins-sec" },
    h("h4", {}, it.result ? "On the board (fixed)" : it.status === "ready" ? "On the board" : "As delivered, on the board"),
    h("div", { class: "frame", style: `aspect-ratio:${ratio}` }, h("canvas", { id: "pv", "aria-label": `Preview on ${board.name}` })),
    h("div", { class: "frame-meta mono" }, h("span", {}, px(board.w, board.h)), h("span", { class: "legend" }, h("i"), "gap: no art here")));
}

async function posterOf(it) {
  if (!it.poster) it.poster = posterFrame(it.file, it.kind).catch(() => null);
  return it.poster;
}

async function resultPoster(it) {
  if (!it.result.poster) it.result.poster = posterFrame(it.result.blob, it.kind).catch(() => null);
  return it.result.poster;
}

let drawToken = 0;
async function drawPreviews(it, board, plan) {
  const token = ++drawToken;
  const cv = $("pv");
  if (!cv || !board) return;
  const bmp = it.result ? await resultPoster(it) : await posterOf(it);
  if (token !== drawToken) return;
  const mode = it.result ? null : "as-is";
  drawOnBoard(cv, board, bmp, it.facts, mode);
  for (const mini of document.querySelectorAll("canvas.mini")) drawOnBoard(mini, board, bmp, it.facts, mini.dataset.mode);
}

// mode: "as-is" draws the art at its delivered size, scaled with the board; null = the art already is the board.
function drawOnBoard(cv, board, bmp, facts, mode) {
  const box = cv.parentElement.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.max(40, Math.round((cv.classList.contains("mini") ? 200 : box.width) * dpr));
  const ch = Math.max(4, Math.round((cw * board.h) / board.w));
  cv.width = cw; cv.height = ch;
  if (cv.classList.contains("mini")) cv.style.aspectRatio = `${board.w / board.h}`;
  const g = cv.getContext("2d");
  const k = cw / board.w;
  hatch(g, 0, 0, cw, ch);
  if (!bmp) {
    g.fillStyle = "#8b939e"; g.font = `${Math.max(9, Math.min(ch * 0.5, 13 * dpr))}px "IBM Plex Sans", sans-serif`;
    g.textBaseline = "middle"; g.fillText("No preview for this video format (it still gets checked and fixed)", 6 * dpr, ch / 2);
    return;
  }
  if (mode === null) { g.drawImage(bmp, 0, 0, cw, ch); return; }
  let p;
  if (mode === "as-is") {
    const sw = facts.w, sh = facts.h; // delivered pixels drawn at true scale against the board
    p = { sw, sh, x: Math.floor((board.w - sw) / 2), y: Math.floor((board.h - sh) / 2) };
    if (sw === board.w && sh === board.h) p = { sw, sh, x: 0, y: 0 };
  } else p = place(facts.w, facts.h, board.w, board.h, mode);
  g.save();
  g.beginPath(); g.rect(0, 0, cw, ch); g.clip();
  g.imageSmoothingQuality = "high";
  g.drawImage(bmp, p.x * k, p.y * k, p.sw * k, p.sh * k);
  g.restore();
  if (mode === "as-is" && (p.sw > board.w || p.sh > board.h)) {
    g.strokeStyle = "#ff5a5f"; g.lineWidth = Math.max(1, dpr); g.setLineDash([4 * dpr, 3 * dpr]);
    g.strokeRect(0.5, 0.5, cw - 1, ch - 1);
  }
}

function hatch(g, x, y, w, hh) {
  g.fillStyle = "#050607"; g.fillRect(x, y, w, hh);
  g.save(); g.beginPath(); g.rect(x, y, w, hh); g.clip();
  g.strokeStyle = "rgba(255,90,95,.45)"; g.lineWidth = 2;
  for (let i = -hh; i < w; i += 7) { g.beginPath(); g.moveTo(x + i, y + hh); g.lineTo(x + i + hh, y); g.stroke(); }
  g.restore();
}

function renderBusy(it) {
  const el = document.getElementById(`busy-${it.id}`);
  if (el) {
    el.querySelector(".busy-text").textContent = it.busy.text;
    el.querySelector(".meter i").style.width = `${Math.round((it.busy.p || 0) * 100)}%`;
  }
  const chip = document.querySelector(`.chip[data-file="${it.id}"] .chip-l`);
  if (chip) chip.textContent = it.busy.p ? `${Math.round(it.busy.p * 100)}%` : "Working…";
}

// ---------------------------------------------------------------- bottom bar + package
function counts() {
  const files = W().files.filter((f) => W().sponsors.get(f.sponsor)?.change !== "remove");
  const c = { all: files.length, ready: 0, fixed: 0, fix: 0, ask: 0, new_art: 0, checking: 0 };
  for (const f of files) c[f.status] = (c[f.status] || 0) + 1;
  return c;
}

function renderBar() {
  const w = W();
  $("bar").hidden = !w.files.length && !w.sponsors.size;
  const c = counts();
  const part = (n, label, cls) => (n ? h("span", { class: `t ${cls}` }, h("b", { class: "mono" }, n), ` ${label}`) : null);
  $("tally").replaceChildren(...[
    h("span", { class: "t" }, h("b", { class: "mono" }, c.all), ` file${c.all === 1 ? "" : "s"}`),
    part(c.ready, "ready", "ok"), part(c.fixed, "fixed", "ok"), part(c.fix, "need a fix", "warn"),
    part(c.ask, "need a board picked", "info"), part(c.new_art, "need new art", "bad"), part(c.checking, "checking", "")].filter(Boolean));
  $("fix-all").disabled = !c.fix;
  const email = $("email");
  email.hidden = !w.downloaded || !spec.sendTo;
  if (spec.sendName) email.textContent = `Email ${spec.sendName}`;
}

function game() {
  const w = W();
  return { venue: venue().name, sport: sport().name, tag: sport().tag, date: w.date, opponent: w.opponent.trim(),
    sender: (localStorage.getItem("sd_sender") || "").trim() };
}

function uniquePath(used, path) {
  if (!used.has(path)) { used.add(path); return path; }
  const dot = path.lastIndexOf(".");
  for (let n = 2; ; n++) {
    const p = `${path.slice(0, dot)} ${n}${path.slice(dot)}`;
    if (!used.has(p)) { used.add(p); return p; }
  }
}

// Everything a download needs settled first: game details, board picks, fixes.
async function readyToPack() {
  const w = W();
  const g = game();
  if (!g.date || !g.opponent) {
    toast("Add the game date and opponent first", true);
    (g.date ? $("g-opp") : $("g-date")).focus();
    return false;
  }
  const c = counts();
  if (c.checking) { toast("Still checking files, one moment", true); return false; }
  if (c.ask) {
    const it = w.files.find((f) => f.status === "ask");
    w.selected = it.id; w.view = "files"; render();
    toast("Pick a board for the highlighted file first", true);
    return false;
  }
  if (c.fix) {
    toast("Fixing what's left first…");
    await fixAll();
    if (counts().fix) { toast("Some files still need a fix. Open them to see why.", true); return false; }
  }
  return true;
}

// The finished copy of one file: right size, right name, its board folder.
function readyFile(it) {
  if (it.status !== "ready" && it.status !== "fixed") return null;
  const meta = sponsorMeta(it.sponsor);
  if (meta.change === "remove") return null;
  const b = boards().find((x) => x.id === (it.result?.boardId || it.board?.id));
  if (!b) return null;
  const ext = it.result ? (it.kind === "video" ? "mp4" : "png") : normExt(it.name);
  return { board: b, name: readyName(it.sponsor, sport().tag, b, ext, meta.tag || it.variant), blob: it.result ? it.result.blob : it.file };
}

function saveBlob(blob, name) {
  const a = h("a", { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 120000);
}

// A PLAYLIST.txt in each board folder: the loop in order, with that board's file names.
function playlistEntries(dir, placed) {
  const w = W();
  if (!w.order.length) return [];
  return boards().map((b) => {
    const mine = placed.filter((p) => p.board.id === b.id);
    if (!mine.length) return null;
    const fileFor = (sponsor) => mine.find((p) => p.sponsor === sponsor)?.out || null;
    return { path: `${dir}/${b.folderName}/PLAYLIST.txt`, data: boardPlaylist(w.order, w.sponsors, b.folderName, fileFor) };
  }).filter(Boolean);
}

async function downloadReadyFiles() {
  if (!(await readyToPack())) return;
  const g = game();
  const files = W().files.map(readyFile).filter(Boolean);
  if (!files.length) return toast("No finished files yet. Drop sponsor files on the Files tab.", true);
  const btn = $("download-ready");
  btn.disabled = true;
  try {
    const root = `${packageName(g).replace(/ - LED changes$/, "")} - LED files`;
    const used = new Set();
    const placed = [];
    const entries = W().files.map((it) => {
      const f = readyFile(it);
      if (!f) return null;
      const path = uniquePath(used, `${root}/${f.board.folderName}/${f.name}`);
      placed.push({ board: f.board, sponsor: it.sponsor, out: path.split("/").pop() });
      return { path, data: f.blob };
    }).filter(Boolean);
    entries.push(...playlistEntries(root, placed));
    if (W().order.length) entries.unshift({ path: `${root}/LOOP ORDER.pdf`, data: await loopPdf(g, W().order, W().sponsors, boardsBy) });
    const blob = await zip(entries, (p) => { btn.textContent = `Zipping ${Math.round(p * 100)}%`; });
    saveBlob(blob, `${root}.zip`);
    const skipped = W().files.filter((f) => f.status === "new_art").length;
    toast(`Downloaded ${files.length} file${files.length === 1 ? "" : "s"}, sorted by board${skipped ? `. ${skipped} that need${skipped === 1 ? "s" : ""} new art left out` : ""}`);
  } catch (e) {
    toast(`Couldn't zip the files: ${e.message}`, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Download files only";
  }
}

async function downloadPackage() {
  const w = W();
  const g = game();
  if (!(await readyToPack())) return;
  const btn = $("download");
  btn.disabled = true;
  btn.textContent = "Packing…";
  try {
    const root = packageName(g);
    const entries = [];
    const used = new Set();
    const placed = [];
    const rows = sponsorRows().map(({ name, meta, files }) => {
      const out = [];
      if (meta.change !== "remove") {
        for (const f of files) {
          entries.push({ path: uniquePath(used, `${root}/02_ORIGINALS/${f.name}`), data: f.file });
          if (f.status === "new_art") {
            const why = f.findings.find((x) => UNFIXABLE.has(x.code));
            entries.push({ path: uniquePath(used, `${root}/03_NEEDS NEW ART/${f.name}`), data: f.file });
            out.push({ board: f.board?.name || "", out: "", source: f.name, fixes: "", status: "new_art", reason: why ? `${why.title}. ${why.msg}` : "Needs new art" });
            continue;
          }
          const b = boards().find((x) => x.id === (f.result?.boardId || f.board.id));
          const ext = f.result ? (f.kind === "video" ? "mp4" : "png") : normExt(f.name);
          const path = uniquePath(used, `${root}/01_BUILD READY/${b.folderName}/${readyName(name, g.tag, b, ext, meta.tag || f.variant)}`);
          entries.push({ path, data: f.result ? f.result.blob : f.file });
          placed.push({ board: b, sponsor: name, out: path.split("/").pop() });
          out.push({ board: b.name, out: path.split("/").pop(), source: f.name, fixes: f.result ? f.result.fixes.join(", ") : "", status: "ready" });
        }
      }
      return { sponsor: name, change: meta.change, seconds: meta.seconds, plays: meta.plays, note: meta.note.trim(), files: out };
    });
    if (!rows.length) return toast("Add at least one sponsor first", true);
    entries.push(...playlistEntries(`${root}/01_BUILD READY`, placed));
    const sheet = changeSheet(g, rows) + (w.order.length ? "\r\n\r\n" + orderText(w.order, w.sponsors) : "");
    entries.unshift({ path: `${root}/CHANGES.txt`, data: sheet }, { path: `${root}/CHANGES.csv`, data: changeCsv(g, rows) });
    if (w.order.length) entries.splice(2, 0, { path: `${root}/LOOP ORDER.pdf`, data: await loopPdf(g, w.order, w.sponsors, boardsBy) });
    const blob = await zip(entries, (p) => { btn.textContent = `Packing ${Math.round(p * 100)}%`; });
    const a = h("a", { href: URL.createObjectURL(blob), download: `${root}.zip` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 120000);
    w.downloaded = true;
    if (spec.sendTo) {
      const subject = `LED changes: ${g.sport} vs ${g.opponent} ${shortDate(g.date)}`;
      const body = `${sheet.length > 1700 ? sheet.slice(0, 1700) + "\r\n…(full list in CHANGES.txt)" : sheet}\r\n\r\nPackage: ${root}.zip (attached, or Box link: )`;
      $("email").href = `mailto:${spec.sendTo}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    }
    toast(`Downloaded ${root}.zip${spec.sendTo ? ". Now email it to " + (spec.sendName || "the operator") : ""}`);
  } catch (e) {
    toast(`Couldn't build the package: ${e.message}`, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Download package";
    renderBar();
  }
}


// ---------------------------------------------------------------- loop order
function boardsBy(name) {
  const names = [...new Set(W().files.filter((f) => f.sponsor === name && f.board && f.status !== "new_art").map((f) => f.board.name))];
  return names.join(", ");
}

let dragFrom = null;
function renderOrder() {
  const w = W();
  const root = $("v-order");
  const { rows, total, missing } = timeline(w.order, w.sponsors);
  const g = game();
  const head = h("div", { class: "ord-head" },
    h("div", {},
      h("h2", {}, "Loop order"),
      h("p", { class: "hint" }, rows.length
        ? `${rows.length} spot${rows.length === 1 ? "" : "s"} · loop runs ${clock(total)} · every board plays this order together`
        : "Every sponsor in the loop shows up here. Drop files on the Files tab, or add sponsors that stay in the loop without new art.")),
    h("div", { class: "btn-row" },
      h("button", { class: "btn", type: "button", onclick: addLoopSponsor }, "Add a sponsor already in the loop"),
      h("button", { class: "btn primary", type: "button", disabled: !rows.length, onclick: downloadOrderPdf }, "Download PDF")));
  const warn = missing.length ? h("p", { class: "ord-warn" }, `No length set for ${[...new Set(missing)].join(", ")}. Type the seconds in so the times add up.`) : null;
  if (!rows.length) { root.replaceChildren(head); return; }
  const table = h("table", { class: "ord" },
    h("thead", {}, h("tr", {}, h("th", { class: "grip" }), h("th", {}, "#"), h("th", {}, "Starts"), h("th", {}, "Sponsor"),
      h("th", {}, "Length"), h("th", {}, "Plays per loop"), h("th", {}, "Change"), h("th", {}, "New files for"), h("th", { class: "mv" }))),
    h("tbody", {}, rows.map((r, i) => {
      const m = w.sponsors.get(r.sponsor);
      return h("tr", {
        draggable: "true", class: r.play > 1 ? "repeat" : "",
        ondragstart: (e) => { dragFrom = i; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", String(i)); e.currentTarget.classList.add("dragging"); },
        ondragend: (e) => { e.currentTarget.classList.remove("dragging"); dragFrom = null; },
        ondragover: (e) => { if (dragFrom != null) { e.preventDefault(); e.currentTarget.classList.add("over"); } },
        ondragleave: (e) => e.currentTarget.classList.remove("over"),
        ondrop: (e) => { if (dragFrom == null) return; e.preventDefault(); e.stopPropagation(); w.order = move(w.order, dragFrom, i); dragFrom = null; render(); },
      },
        h("td", { class: "grip", title: "Drag to reorder", "aria-hidden": "true" }, "⋮⋮"),
        h("td", { class: "mono" }, r.pos),
        h("td", { class: "mono" }, clock(r.start)),
        h("td", { class: "who" }, h("b", {}, r.sponsor), r.plays > 1 ? h("span", { class: "hint" }, ` ${r.play} of ${r.plays}`) : null),
        h("td", {}, h("span", { class: "pre mono" }, ":"), h("input", { type: "number", min: 1, max: 600, value: m.seconds ?? "", class: "n2", "aria-label": `Seconds for ${r.sponsor}`,
          onchange: (e) => { m.seconds = clampInt(e.target.value, 1, 600); render(); } })),
        h("td", {}, h("input", { type: "number", min: 1, max: 20, value: m.plays, class: "n1", "aria-label": `Plays per loop for ${r.sponsor}`,
          onchange: (e) => { m.plays = clampInt(e.target.value, 1, 20) || 1; render(); } })),
        h("td", {}, r.play === 1 && r.change !== "none" ? h("span", { class: `badge ${r.change}` }, CHANGE_WORDS[r.change]) : h("span", { class: "hint" }, r.play === 1 ? "no change" : "")),
        h("td", { class: "hint" }, boardsBy(r.sponsor) || (r.play === 1 ? "none (already on the boards)" : "")),
        h("td", { class: "mv" },
          h("button", { class: "btn quiet small", type: "button", "aria-label": "Move up", disabled: i === 0, onclick: () => { w.order = move(w.order, i, i - 1); render(); } }, "↑"),
          h("button", { class: "btn quiet small", type: "button", "aria-label": "Move down", disabled: i === rows.length - 1, onclick: () => { w.order = move(w.order, i, i + 1); render(); } }, "↓"),
          h("button", { class: "btn quiet small danger", type: "button", "aria-label": `Delete spot ${r.pos} (${r.sponsor})`,
            title: r.plays > 1 ? "Delete this spot" : `Take ${r.sponsor} out of the loop`, onclick: () => deleteSpot(i) }, "✕")));
    })),
    h("tfoot", {}, h("tr", {}, h("td"), h("td"), h("td", { class: "mono" }, clock(total)), h("td", { colspan: 6 }, h("b", {}, "End of loop"), h("span", { class: "hint" }, ` · ${g.sport}${g.opponent ? " vs " + g.opponent : ""}`)))));
  root.replaceChildren(head, warn || "", h("div", { class: "ord-wrap" }, table));
}

function addLoopSponsor() {
  const name = (prompt("Which sponsor stays in the loop? (no new files needed)") || "").replace(/[\\/:*?"<>|]+/g, " ").trim();
  if (!name) return;
  const isNew = !W().sponsors.has(name);
  const m = sponsorMeta(name);
  if (isNew) { m.change = "none"; m.seconds = 30; }
  render();
}

async function downloadOrderPdf() {
  const g = game();
  try {
    const blob = await loopPdf(g, W().order, W().sponsors, boardsBy);
    const name = `${packageName(g).replace(/ - LED changes$/, "")} - Loop order.pdf`;
    const a = h("a", { href: URL.createObjectURL(blob), download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    toast(`Downloaded ${name}`);
  } catch (e) {
    toast(`Couldn't make the PDF: ${e.message}`, true);
  }
}

// ---------------------------------------------------------------- saved games
let saveTimer = null;
let saving = false;
const hasContent = (w) => w && (w.files.length || w.sponsors.size || w.opponent || w.date);

function scheduleSave() {
  const w = W();
  if (!hasContent(w)) return;
  clearTimeout(saveTimer);
  const vid = venueId;
  saveTimer = setTimeout(() => { saveTimer = null; saveNow(vid); }, 1200);
}

async function flushSave() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; await saveNow(venueId); }
  while (saving) await new Promise((r) => setTimeout(r, 100));
}

async function saveNow(vid) {
  const w = work[vid];
  if (!hasContent(w)) return;
  if (saving) { setTimeout(() => saveNow(vid), 500); return; }
  saving = true;
  if (!w.gameId) w.gameId = `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const id = w.gameId;
  const blobs = [];
  const keys = new Set();
  const files = w.files.filter((f) => f.facts).map((f) => {
    f.key = f.key || `f${f.id}x${Date.now().toString(36)}`;
    const origKey = `${id}/${f.key}/orig`;
    keys.add(origKey);
    if (!w.savedKeys.has(origKey)) blobs.push({ key: origKey, blob: f.file });
    let fixedKey = null;
    if (f.result) {
      f.result.key = f.result.key || `${id}/${f.key}/fixed-${Date.now().toString(36)}`;
      fixedKey = f.result.key;
      keys.add(fixedKey);
      if (!w.savedKeys.has(fixedKey)) blobs.push({ key: fixedKey, blob: f.result.blob });
    }
    return { key: f.key, name: f.name, type: f.file.type, sponsor: f.sponsor, assigned: f.assigned, autoAssigned: !!f.autoAssigned,
      variant: f.variant, origKey, fixedKey,
      result: f.result ? { ops: f.result.ops, boardId: f.result.boardId, w: f.result.w, h: f.result.h, fixes: f.result.fixes, seconds: f.result.seconds } : null };
  });
  const rec = { id, venueId: vid, sportIx: w.sportIx, sport: venue().sports[w.sportIx]?.name || "", date: w.date, opponent: w.opponent,
    sponsors: [...w.sponsors].map(([name, m]) => ({ name, ...m })), order: w.order, files, savedAt: Date.now(), sharedId: w.sharedId || null,
    loop: timeline(w.order, w.sponsors).total };
  try {
    await saveGame(rec, blobs, [...w.savedKeys].filter((k) => !keys.has(k)));
    w.savedKeys = keys;
    w.savedAt = rec.savedAt;
    if (vid === venueId) $("saved-note").textContent = `Saved ${new Date(rec.savedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  } catch (e) {
    toast(`Couldn't save this game: ${e.message}`, true);
  } finally {
    saving = false;
  }
  refreshGameCount();
}

// Reopen the venue's most recently saved game when nothing is open yet.
async function resumeLatest() {
  if (hasContent(W())) return;
  try {
    const list = await listGames(venueId);
    if (!list.length || hasContent(W())) return;
    const latest = list.reduce((a, b) => (b.savedAt > a.savedAt ? b : a));
    await openGame(latest.id);
  } catch { /* storage blocked: start blank */ }
}

async function refreshGameCount() {
  try { const n = (await listGames(venueId)).length; $("games-count").textContent = n || ""; } catch { /* storage blocked */ }
}

async function newGame(from = null) {
  await flushSave();
  const w = freshWork();
  if (from) {
    w.sportIx = from.sportIx;
    for (const s of from.sponsors) {
      if (s.change === "remove") continue;
      w.sponsors.set(s.name, { change: "none", seconds: s.seconds, plays: s.plays, tag: s.tag || "", note: "" });
    }
    w.order = syncOrder(from.order, w.sponsors);
    w.view = "order";
  }
  work[venueId] = w;
  $("saved-note").textContent = "";
  render();
  toast(from ? `New game started with ${w.order.length} spots from ${from.opponent || "that game"}. Set the date and opponent.` : "New game started");
  if (from) $("g-date").focus();
}

async function openGame(id) {
  await flushSave();
  const rec = await loadGame(id);
  if (!rec) return toast("That game isn't saved here any more", true);
  const w = freshWork();
  Object.assign(w, { sportIx: rec.sportIx, date: rec.date, opponent: rec.opponent, gameId: rec.id, savedAt: rec.savedAt, view: "files", sharedId: rec.sharedId || null });
  for (const s of rec.sponsors) { const { name, ...m } = s; w.sponsors.set(name, m); }
  w.order = rec.order;
  const keys = new Set();
  for (const f of rec.files) {
    if (!f.blob) continue;
    keys.add(f.origKey);
    const file = new File([f.blob], f.name, { type: f.type || f.blob.type });
    const it = { id: nextId++, key: f.key, file, name: f.name, variant: f.variant, kind: null, facts: null, sponsor: f.sponsor,
      assigned: f.assigned, autoAssigned: f.autoAssigned, board: null, findings: [], status: "checking", result: null, busy: null, poster: null };
    if (f.result && f.fixedBlob) { it.result = { ...f.result, blob: f.fixedBlob, key: f.fixedKey, poster: null }; keys.add(f.fixedKey); }
    w.files.push(it);
  }
  w.savedKeys = keys;
  w.selected = w.files[0]?.id || null;
  work[venueId] = w;
  render();
  for (const it of w.files) { it.facts = await probe(it.file); it.kind = it.facts.kind; recheck(it); }
  $("saved-note").textContent = `Saved ${new Date(rec.savedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  render();
  toast(`Opened ${rec.sport} vs ${rec.opponent || "?"}`);
}

let gamesToken = 0;
async function renderGames() {
  const token = ++gamesToken;
  const root = $("v-games");
  let list = [];
  try { list = await listGames(venueId); } catch (e) {
    root.replaceChildren(h("p", { class: "hint err" }, `Saved games aren't available in this browser: ${e.message}`));
    return;
  }
  if (token !== gamesToken) return;
  const head = h("div", { class: "ord-head" }, h("div", {}, h("h2", {}, `Saved games at ${venue().name}`),
    h("p", { class: "hint" }, "Games save on their own as you work, files and fixes included, in this browser on this computer.")),
    null);
  if (!list.length) { root.replaceChildren(head, h("p", { class: "empty" }, "No saved games yet.")); return; }
  const cur = W().gameId;
  root.replaceChildren(head, h("div", { class: "game-list" }, list.map((g) => h("article", { class: `gcard${g.id === cur ? " current" : ""}` },
    h("div", { class: "gdate mono" }, g.date ? prettyDate(g.date) : "No date"),
    h("h3", {}, `${g.sport || "Game"} vs ${g.opponent || "?"}`),
    h("p", { class: "hint" }, `${g.files.length} file${g.files.length === 1 ? "" : "s"} · ${g.order.length} spots · loop ${clock(g.loop || 0)}`),
    h("p", { class: "hint" }, g.id === cur ? "Open now" : `Saved ${new Date(g.savedAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`),
    h("div", { class: "btn-row" },
      h("button", { class: "btn primary small", type: "button", disabled: g.id === cur, onclick: () => openGame(g.id) }, "Open"),
      h("button", { class: "btn small", type: "button", title: "Same sponsors, lengths and order. No files, nothing marked as changed.", onclick: () => newGame(g) }, "Start next game from this"),
      h("button", { class: "btn quiet small danger", type: "button", onclick: async () => {
        if (!confirm(`Delete ${g.sport} vs ${g.opponent || "?"} and its files from this computer? This can't be undone.`)) return;
        await deleteGame(g.id);
        if (g.id === cur) { W().gameId = null; W().savedKeys = new Set(); }
        refreshGameCount(); render();
      } }, "Delete"))))));
}

// ---------------------------------------------------------------- share a game by link
function shareLink() {
  const w = W();
  const g = encodeGame({
    venue: venueId, sportIx: w.sportIx, date: w.date, opponent: w.opponent,
    sponsors: [...w.sponsors].map(([name, m]) => ({ name, ...m })),
    order: w.order.map((x) => x.sponsor),
  });
  return `${location.origin}${location.pathname}#s=${encodeSpec(spec)}&v=${encodeURIComponent(venueId)}&g=${g}`;
}

async function shareGame() {
  const w = W();
  if (!w.sponsors.size) return toast("Add sponsors or set up the loop first, then share it", true);
  const link = shareLink();
  const what = `${sport().name}${w.opponent ? " vs " + w.opponent : ""}`;
  try {
    await navigator.clipboard.writeText(link);
    toast(`Link to ${what} copied. Paste it in an email. It carries the loop setup, not the files.`);
  } catch {
    prompt(`Copy this link to share ${what}:`, link);
  }
}

// Open a game that arrived in a link. Opening the same link again reopens the same game.
async function importShared(g) {
  const v = spec.venues.find((x) => x.id === g.venue);
  if (!v) return toast("That shared game is for a venue this link doesn't have", true);
  try {
    const existing = (await listGames(venueId)).find((r) => r.sharedId && r.sharedId === g.id);
    if (existing) { await openGame(existing.id); W().view = "order"; render(); return; }
  } catch { /* storage blocked: still show the game */ }
  await flushSave();
  const w = freshWork();
  Object.assign(w, { sportIx: Math.min(g.sportIx, v.sports.length - 1), date: g.date, opponent: g.opponent, sharedId: g.id, view: "order" });
  for (const s of g.sponsors) { const { name, ...m } = s; w.sponsors.set(name, m); }
  w.order = syncOrder(g.order.map((sponsor) => ({ sponsor })), w.sponsors);
  work[venueId] = w;
  render();
  toast(`${v.sports[w.sportIx]?.name || "Game"} vs ${g.opponent || "?"} loaded from the link. Drop in the files on the Files tab.`);
}

// ---------------------------------------------------------------- boards editor
let draft = null;
function openBoards() {
  draft = structuredClone(venue().boards);
  $("bd-venue").textContent = venue().name;
  $("bd-error").textContent = "";
  renderBoardsTable();
  $("boards-dlg").showModal();
}

function renderBoardsTable() {
  const tags = [...new Set(venue().sports.map((s) => s.tag))];
  const row = (b, i) => h("tr", {},
    h("td", {}, h("input", { value: b.name, maxlength: 40, "aria-label": "Board name", oninput: (e) => { b.name = e.target.value; } })),
    h("td", {}, h("input", { type: "number", min: 1, max: 20000, value: b.w, class: "n4", "aria-label": "Width", oninput: (e) => { b.w = Number(e.target.value); } })),
    h("td", { class: "x" }, "×"),
    h("td", {}, h("input", { type: "number", min: 1, max: 20000, value: b.h, class: "n4", "aria-label": "Height", oninput: (e) => { b.h = Number(e.target.value); } })),
    h("td", {}, h("select", { "aria-label": "Plays", onchange: (e) => { b.accepts = e.target.value; } },
      [["any", "Video or still"], ["video", "Video only"], ["still", "Stills only"]].map(([v, t]) => h("option", { value: v, selected: b.accepts === v }, t)))),
    tags.length > 1 ? h("td", {}, h("select", { "aria-label": "Sport", onchange: (e) => { b.sports = e.target.value ? [e.target.value] : []; } },
      h("option", { value: "" }, "All sports"), tags.map((t) => h("option", { value: t, selected: b.sports.length === 1 && b.sports[0] === t }, `${t} only`)))) : null,
    h("td", {}, h("button", { class: "btn quiet small danger", type: "button", onclick: () => { draft.splice(i, 1); renderBoardsTable(); } }, "Remove")));
  $("bd-table").replaceChildren(
    h("thead", {}, h("tr", {}, h("th", {}, "Board"), h("th", {}, "Width"), h("th"), h("th", {}, "Height"), h("th", {}, "Plays"), tags.length > 1 ? h("th", {}, "Sport") : null, h("th"))),
    h("tbody", {}, draft.map(row)));
}

function draftSpec() {
  const next = structuredClone(spec);
  next.venues.find((v) => v.id === venueId).boards = draft.map((b, i) => ({
    ...b, id: b.id || `b${Date.now().toString(36)}${i}`, name: (b.name || "").trim(), w: Math.round(b.w), h: Math.round(b.h),
  }));
  return validateSpec(next);
}

function saveBoards(copyOnly) {
  try {
    const next = draftSpec();
    const names = next.venues.find((v) => v.id === venueId).boards.map((b) => b.name.toLowerCase());
    if (new Set(names).size !== names.length) throw new Error("Two boards have the same name");
    if (copyOnly) {
      const link = `${location.origin}${location.pathname}#s=${encodeSpec(next)}&v=${encodeURIComponent(venueId)}`;
      navigator.clipboard.writeText(link).then(() => toast("New link copied"), () => toast("Couldn't copy. Save, then copy the address bar.", true));
      return;
    }
    spec = next;
    writeHash();
    for (const f of W().files) recheck(f);
    $("boards-dlg").close();
    render();
    toast("Boards saved on this computer");
  } catch (e) {
    $("bd-error").textContent = e.message;
  }
}

// ---------------------------------------------------------------- toast
let toastTimer = null;
function toast(text, bad = false) {
  const t = $("toast");
  t.textContent = text;
  t.className = `toast${bad ? " bad" : ""}`;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 6000 : 3500);
}

// ---------------------------------------------------------------- wiring
function wire() {
  $("pick-files").onclick = (e) => { e.stopPropagation(); $("file-input").click(); };
  $("pick-folder").onclick = (e) => { e.stopPropagation(); $("folder-input").click(); };
  $("file-input").onchange = (e) => { addFiles(e.target.files); e.target.value = ""; };
  $("folder-input").onchange = (e) => { addFiles(e.target.files); e.target.value = ""; };
  $("drop").onkeydown = (e) => { if (e.target === $("drop") && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); $("file-input").click(); } };
  $("clear-all").onclick = deleteAllFiles;
  $("share-game").onclick = shareGame;
  document.addEventListener("keydown", (e) => {
    if ((e.key !== "Delete" && e.key !== "Backspace") || e.target.closest("input, textarea, select, [contenteditable]")) return;
    if (W().view !== "files" || document.querySelector("dialog[open]")) return;
    const it = W().files.find((f) => f.id === W().selected);
    if (it && !it.busy) { e.preventDefault(); removeFile(it); }
  });
  $("add-remove").onclick = (e) => {
    e.stopPropagation();
    const name = prompt("Which sponsor comes out of the loop?");
    if (!name || !name.trim()) return;
    const m = sponsorMeta(name.replace(/[\\/:*?"<>|]+/g, " ").trim());
    m.change = "remove";
    render();
  };
  let depth = 0;
  window.addEventListener("dragenter", (e) => { if (!spec || !e.dataTransfer?.types?.includes("Files")) return; e.preventDefault(); depth++; $("veil").hidden = false; });
  window.addEventListener("dragleave", () => { if (--depth <= 0) { depth = 0; $("veil").hidden = true; } });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", async (e) => {
    e.preventDefault(); depth = 0; $("veil").hidden = true;
    if (!spec || !e.dataTransfer?.types?.includes("Files")) return;
    W().view = "files";
    addFiles(await filesFromDrop(e.dataTransfer));
  });
  $("g-sport").onchange = (e) => { W().sportIx = Number(e.target.value); for (const f of W().files) recheck(f); render(); };
  $("g-date").onchange = (e) => { W().date = e.target.value; W().downloaded = false; render(); };
  $("g-opp").oninput = (e) => { W().opponent = e.target.value; W().downloaded = false; scheduleSave(); };
  $("g-sender").onchange = (e) => localStorage.setItem("sd_sender", e.target.value.trim());
  $("fix-all").onclick = fixAll;
  for (const b of $("views").querySelectorAll("button[data-view]")) b.onclick = () => { W().view = b.dataset.view; render(); };
  $("new-game").onclick = () => newGame();
  $("download").onclick = downloadPackage;
  $("download-ready").onclick = downloadReadyFiles;
  $("open-help").onclick = () => $("help").showModal();
  $("open-boards").onclick = openBoards;
  $("bd-add").onclick = () => { draft.push({ id: "", name: "", w: 0, h: 0, accepts: "any", fps: 0, file: "", folder: "", sports: [], alias: {}, hints: [] }); renderBoardsTable(); };
  $("bd-cancel").onclick = () => $("boards-dlg").close();
  $("bd-save").onclick = () => saveBoards(false);
  $("bd-copy").onclick = () => saveBoards(true);
  window.addEventListener("resize", () => renderSoon());
  window.addEventListener("beforeunload", (e) => {
    if (saving || saveTimer) { e.preventDefault(); e.returnValue = ""; }
  });
}

wire();
if (loadSpec()) {
  workFor(venueId);
  writeHash();
  render();
  refreshGameCount();
  if (sharedGame) importShared(sharedGame).then(refreshGameCount);
  else resumeLatest();
  if (shareError) toast(shareError, true);
  if (!localStorage.getItem("sd_seen_help")) { localStorage.setItem("sd_seen_help", "1"); $("help").showModal(); }
}
