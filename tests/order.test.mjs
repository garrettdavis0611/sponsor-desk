import { test } from "node:test";
import assert from "node:assert/strict";
import { syncOrder, move, timeline, clock, orderText } from "../js/order.js";

const sp = (entries) => new Map(entries.map(([n, seconds, plays, change = "update"]) => [n, { seconds, plays, change }]));

test("order gets one slot per play and drops removed sponsors", () => {
  const s = sp([["A", 30, 1], ["B", 15, 3], ["C", 30, 1, "remove"]]);
  const o = syncOrder([{ sponsor: "C" }, { sponsor: "B" }], s);
  assert.deepEqual(o.map((x) => x.sponsor), ["B", "A", "B", "B"]);
  s.get("B").plays = 1;
  assert.deepEqual(syncOrder(o, s).map((x) => x.sponsor), ["B", "A"]);
});

test("moving slots and the running clock", () => {
  const s = sp([["A", 30, 1], ["B", 15, 2]]);
  let o = syncOrder([], s);
  o = move(o, 2, 0);
  const t = timeline(o, s);
  assert.deepEqual(t.rows.map((r) => [r.sponsor, r.start, r.play]), [["B", 0, 1], ["A", 15, 1], ["B", 45, 2]]);
  assert.equal(t.total, 60);
  assert.equal(clock(852), "14:12");
  assert.match(orderText(o, s), /3 spots, loop runs 1:00/);
});

test("missing lengths are flagged", () => {
  const s = sp([["A", null, 1]]);
  assert.deepEqual(timeline(syncOrder([], s), s).missing, ["A"]);
});
