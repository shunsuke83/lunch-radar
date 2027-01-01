import { strToU8, zipSync } from "fflate";

const ns = "http://schemas.openxmlformats.org/";
const sheet = ns + "spreadsheetml/2006/main";
const rel = ns + "officeDocument/2006/relationships";
const start = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const relationship = (kind:string, target:string) => start + '<Relationships xmlns="' + ns +
  'package/2006/relationships"><Relationship Id="rId1" Type="' + rel + '/' + kind +
  '" Target="' + target + '"/></Relationships>';
type Cell = string | number | undefined;

// Every external text value is an inline string, never a formula or external workbook relationship.
function cell(value: Cell) {
  if (typeof value === "number" && Number.isFinite(value)) return "<c><v>" + value + "</v></c>";
  const text = Array.from(String(value ?? "")).filter(ch => ch.charCodeAt(0) >= 32)
    .join("").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return '<c t="inlineStr"><is><t xml:space="preserve">' + text + "</t></is></c>";
}
export function workbook(rows: Cell[][], widths: number[]) {
  if (!rows.length || widths.length > 26 || !widths.length || rows.some(r => r.length !== widths.length)) throw Error("열 개수를 확인해 주세요.");
  const end = String.fromCharCode(64 + widths.length) + rows.length;
  const cols = widths.map((w,i) => '<col min="' + (i+1) + '" max="' + (i+1) + '" width="' + w + '" customWidth="1"/>').join("");
  const xml = rows.map((r,i) => '<row r="' + (i+1) + '">' + r.map(cell).join("") + "</row>").join("");
  return zipSync({
    "[Content_Types].xml": strToU8(start + '<Types xmlns="' + ns + 'package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'),
    "_rels/.rels": strToU8(relationship("officeDocument", "xl/workbook.xml")),
    "xl/workbook.xml": strToU8(start + '<workbook xmlns="' + sheet + '" xmlns:r="' + rel +
      '"><sheets><sheet name="매장 검토" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels": strToU8(relationship("worksheet", "worksheets/sheet1.xml")),
    "xl/worksheets/sheet1.xml": strToU8(start + '<worksheet xmlns="' + sheet + '"><sheetViews><sheetView workbookViewId="0">' +
      '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>' +
      cols + '</cols><sheetData>' + xml + '</sheetData><autoFilter ref="A1:' + end + '"/></worksheet>'),
  });
}

export function downloadReview(rows: Cell[][], widths: number[]) {
  const data = new Uint8Array(workbook(rows, widths));
  const url = URL.createObjectURL(new Blob([data], {type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}));
  const link = document.createElement("a");
  link.download = "LunchRadar_" + new Date().toLocaleDateString("sv-SE", {timeZone:"Asia/Seoul"}) + "_review.xlsx";
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
