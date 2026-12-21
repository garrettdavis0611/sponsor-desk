// Loop order: the sequence sponsors play in, one slot per play. Pure functions (tested in node).
// order = [{ sponsor }] ; sponsors = Map(name -> { change, seconds, plays, ... })

// Make the order agree with the sponsor list: every sponsor in the loop gets exactly
// `plays` slots (new ones go at the end, extras come off the end); removed sponsors drop out.
export function syncOrder(order, sponsors) {
  const inLoop = (name) => sponsors.has(name) && sponsors.get(name).change !== "remove";
  const out = (order || []).filter((s) => inLoop(s.sponsor)).map((s) => ({ sponsor: s.sponsor }));
  for (const [name, m] of sponsors) {
    if (m.change === "remove") continue;
    const want = Math.max(1, m.plays || 1);
    let have = out.filter((s) => s.sponsor === name).length;
    while (have < want) { out.push({ sponsor: name }); have++; }
    for (let i = out.length - 1; i >= 0 && have > want; i--) if (out[i].sponsor === name) { out.splice(i, 1); have--; }
  }
  return out;
}

export function move(order, from, to) {
  const out = order.slice();
  if (from < 0 || from >= out.length || to < 0 || to >= out.length) return out;
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x);
  return out;
}

export const clock = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

// Slots with start times. A missing length counts as 0 and is flagged.
export function timeline(order, sponsors) {
  let t = 0;
  const count = new Map();
  const rows = order.map((slot, i) => {
    const m = sponsors.get(slot.sponsor) || {};
    const n = (count.get(slot.sponsor) || 0) + 1;
    count.set(slot.sponsor, n);
    const row = { pos: i + 1, sponsor: slot.sponsor, start: t, seconds: m.seconds || 0, change: m.change || "none",
      play: n, plays: Math.max(1, m.plays || 1) };
    t += row.seconds;
    return row;
  });
  return { rows, total: t, missing: rows.filter((r) => !r.seconds).map((r) => r.sponsor) };
}

// Plain-text version for CHANGES.txt.
export function orderText(order, sponsors) {
  const { rows, total } = timeline(order, sponsors);
  const lines = rows.map((r) => `${String(r.pos).padStart(3)}  ${clock(r.start).padStart(6)}  :${String(r.seconds).padStart(2, "0")}  ${r.sponsor}${r.plays > 1 ? `  (${r.play} of ${r.plays})` : ""}`);
  return [`LOOP ORDER (${rows.length} spots, loop runs ${clock(total)})`, "  #   start  len  sponsor", ...lines].join("\r\n");
}

// One board's run sheet for building its playlist on the board software:
// every spot in loop order, with the exact file to drop in.
export function boardPlaylist(order, sponsors, boardName, fileFor) {
  const { rows, total } = timeline(order, sponsors);
  const lines = rows.map((r) => {
    const len = r.seconds ? `:${String(r.seconds).padStart(2, "0")}` : " ?? ";
    const file = fileFor(r.sponsor) || "(no new file - use what is already loaded)";
    return `${String(r.pos).padStart(3)}  ${clock(r.start).padStart(6)}  ${len}  ${r.sponsor}${r.plays > 1 ? ` (${r.play} of ${r.plays})` : ""}\r\n                    ${file}`;
  });
  return [`${boardName} PLAYLIST  (${rows.length} spots, loop runs ${clock(total)})`,
    "Same order and lengths on every board so they stay in lockstep. Stills: set the duration to the length shown.",
    "", "  #   start  len  sponsor / file", ...lines].join("\r\n") + "\r\n";
}
