// Loop order as a one-page-per-~40-rows PDF, built with jsPDF (loaded on first use).
import { timeline, clock } from "./order.js";
import { prettyDate, CHANGE_WORDS } from "./pack.js";

let lib = null;
function load() {
  if (!lib) lib = new Promise((ok, bad) => {
    const s = document.createElement("script");
    s.src = new URL("../vendor/jspdf/jspdf.umd.min.js", import.meta.url).href;
    s.onload = () => ok(window.jspdf.jsPDF);
    s.onerror = () => { lib = null; bad(new Error("The PDF maker didn't load")); };
    document.head.append(s);
  });
  return lib;
}

// game: { venue, sport, date, opponent, sender }; boardsBy: sponsor -> "East, West"
export async function loopPdf(game, order, sponsors, boardsBy = () => "") {
  const JsPDF = await load();
  const doc = new JsPDF({ unit: "pt", format: "letter" });
  const { rows, total } = timeline(order, sponsors);
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 48;
  const cols = [M, M + 30, M + 82, M + 128, M + 300, M + 368];
  const head = (first) => {
    let y = M;
    if (first) {
      doc.setFillColor(245, 166, 35); doc.rect(M, y - 10, 18, 4, "F"); doc.rect(M, y - 4, 12, 4, "F");
      doc.setFont("helvetica", "bold"); doc.setFontSize(20); doc.setTextColor(18, 20, 23);
      doc.text(`${game.sport} vs ${game.opponent || "?"}`.toUpperCase(), M + 26, y);
      y += 18;
      doc.setFont("helvetica", "normal"); doc.setFontSize(11); doc.setTextColor(90, 96, 105);
      doc.text(`${prettyDate(game.date)}  ·  ${game.venue}  ·  LED loop order`, M, y);
      y += 15;
      doc.text(`${rows.length} spots  ·  loop runs ${clock(total)}${game.sender ? `  ·  from ${game.sender}` : ""}`, M, y);
      y += 24;
    }
    doc.setFont("helvetica", "bold"); doc.setFontSize(8.5); doc.setTextColor(120, 126, 135);
    ["#", "START", "LENGTH", "SPONSOR", "CHANGE", "BOARDS"].forEach((t, i) => doc.text(t, cols[i], y));
    doc.setDrawColor(200, 204, 210); doc.line(M, y + 5, W - M, y + 5);
    return y + 19;
  };
  let y = head(true);
  doc.setFontSize(10.5);
  for (const r of rows) {
    if (y > H - M - 20) { doc.addPage(); y = head(false); }
    if (r.pos % 2 === 0) { doc.setFillColor(244, 245, 247); doc.rect(M - 4, y - 12, W - 2 * M + 8, 17, "F"); }
    doc.setFont("courier", "normal"); doc.setTextColor(18, 20, 23);
    doc.text(String(r.pos), cols[0], y); doc.text(clock(r.start), cols[1], y); doc.text(`:${String(r.seconds).padStart(2, "0")}`, cols[2], y);
    doc.setFont("helvetica", "bold");
    doc.text(doc.splitTextToSize(r.sponsor + (r.plays > 1 ? `  (${r.play}/${r.plays})` : ""), 166)[0], cols[3], y);
    doc.setFont("helvetica", "normal"); doc.setTextColor(r.change === "add" ? 30 : 90, r.change === "add" ? 140 : 96, r.change === "add" ? 90 : 105);
    doc.text(r.play === 1 && r.change !== "none" ? CHANGE_WORDS[r.change] : "", cols[4], y);
    doc.setTextColor(90, 96, 105);
    doc.text(doc.splitTextToSize(boardsBy(r.sponsor) || "", W - M - cols[5])[0] || "", cols[5], y);
    y += 17;
  }
  doc.setDrawColor(200, 204, 210); doc.line(M, y - 8, W - M, y - 8);
  doc.setFont("helvetica", "bold"); doc.setTextColor(18, 20, 23);
  doc.text(`Loop total ${clock(total)}`, cols[3], y + 8);
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p); doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(150, 155, 162);
    doc.text(`Sponsor Desk  ·  page ${p} of ${pages}`, M, H - 24);
  }
  return doc.output("blob");
}
