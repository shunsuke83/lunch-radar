import { readFileSync } from "node:fs";
function parseCsv(raw) {
  const text = raw.replace(/^\uFEFF/, "");
  const rows = [];
  let i = 0;
  const len = text.length;
  const readCell = () => {
    if (text[i] === '"') {
      i++;
      let s = "";
      while (i < len) {
        if (text[i] === '"' && text[i + 1] === '"') {
          s += '"';
          i += 2;
          continue;
        }
        if (text[i] === '"') {
          i++;
          break;
        }
        s += text[i++];
      }
      if (text[i] === ",") i++;
      return s;
    }
    let s = "";
    while (i < len && text[i] !== "," && text[i] !== "\n" && text[i] !== "\r") s += text[i++];
    if (text[i] === "\r") i++;
    if (text[i] === "\n") i++;
    else if (text[i] === ",") i++;
    return s;
  };
  const header = [];
  while (i < len && text[i] !== "\n" && text[i] !== "\r") {
    header.push(readCell());
    if (text[i - 1] === "\n" || text[i - 1] === "\r") break;
  }
  if (text[i] === "\r") i++;
  if (text[i] === "\n") i++;
  while (i < len) {
    if (text[i] === "\r" || text[i] === "\n") {
      i++;
      continue;
    }
    const row = {};
    for (let c = 0; c < header.length; c++) row[header[c]] = readCell();
    rows.push(row);
  }
  return rows;
}
const path = process.argv[2] || "outputs/lunch-radar-jmtguri/jmtguri-new-places.csv";
const rows = parseCsv(readFileSync(path, "utf8"));
const c = {};
for (const r of rows) {
  const v = r["JMTguri 판정"] || "(empty)";
  c[v] = (c[v] || 0) + 1;
}
console.log(JSON.stringify({ total: rows.length, byVerdict: c }, null, 2));
