/** 写入路径单测用的最小 xlsx 夹具（JSZip 现场拼装，不入库二进制）。 */

import JSZip from "jszip";
import { inspectXlsx } from "./xlsx.mjs";

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const NS_R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const REL_BASE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const CT_BASE = "application/vnd.openxmlformats-officedocument.spreadsheetml";

/**
 * Sheet 数据（sheetId=1）：A1..A3 = 10/20/30（A1 带样式 s=1），B1 共享字符串 "名称"，
 * A4 = SUM(A1:A3) 缓存 60，C1..C3 共享公式 A1*2（主格 C1），D1 = TODAY() 缓存 45000；
 * Sheet 汇总（sheetId=2）：A1 = 数据!A4 缓存 60。另含 definedName（局部于汇总）与 calcChain。
 */
const SHEET1 =
  `<worksheet ${NS} ${NS_R}><sheetData>` +
  '<row r="1"><c r="A1" s="1"><v>10</v></c><c r="B1" t="s"><v>0</v></c>' +
  '<c r="C1"><f t="shared" ref="C1:C3" si="0">A1*2</f><v>20</v></c><c r="D1"><f>TODAY()</f><v>45000</v></c></row>' +
  '<row r="2"><c r="A2"><v>20</v></c><c r="C2"><f t="shared" si="0"/><v>40</v></c></row>' +
  '<row r="3"><c r="A3"><v>30</v></c><c r="C3"><f t="shared" si="0"/><v>60</v></c></row>' +
  '<row r="4"><c r="A4"><f>SUM(A1:A3)</f><v>60</v></c></row>' +
  '<row r="9"><c r="A9"><v>9</v></c></row>' +
  "</sheetData></worksheet>";

const SHEET2 =
  `<worksheet ${NS} ${NS_R}><sheetData>` +
  '<row r="1"><c r="A1"><f>数据!A4</f><v>60</v></c></row>' +
  "</sheetData></worksheet>";

export async function buildFixtureBase64() {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      `<Override PartName="/xl/workbook.xml" ContentType="${CT_BASE}.sheet.main+xml"/>` +
      `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="${CT_BASE}.worksheet+xml"/>` +
      `<Override PartName="/xl/worksheets/sheet2.xml" ContentType="${CT_BASE}.worksheet+xml"/>` +
      `<Override PartName="/xl/calcChain.xml" ContentType="${CT_BASE}.calcChain+xml"/>` +
      "</Types>",
  );
  zip.file(
    "xl/workbook.xml",
    `<workbook ${NS} ${NS_R}><bookViews><workbookView activeTab="1"/></bookViews><sheets>` +
      '<sheet name="数据" sheetId="1" r:id="rId1"/><sheet name="汇总" sheetId="2" r:id="rId2"/>' +
      '</sheets><definedNames><definedName name="Total" localSheetId="1">汇总!$A$1</definedName></definedNames>' +
      '<calcPr calcId="191029"/></workbook>',
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      `<Relationship Id="rId1" Type="${REL_BASE}/worksheet" Target="worksheets/sheet1.xml"/>` +
      `<Relationship Id="rId2" Type="${REL_BASE}/worksheet" Target="worksheets/sheet2.xml"/>` +
      `<Relationship Id="rId3" Type="${REL_BASE}/sharedStrings" Target="sharedStrings.xml"/>` +
      `<Relationship Id="rId4" Type="${REL_BASE}/calcChain" Target="calcChain.xml"/>` +
      "</Relationships>",
  );
  zip.file("xl/sharedStrings.xml", `<sst ${NS} count="1" uniqueCount="1"><si><t>名称</t></si></sst>`);
  zip.file(
    "xl/styles.xml",
    `<styleSheet ${NS}><fonts count="2"><font><sz val="11"/></font><font><b/><sz val="11"/></font></fonts>` +
      '<fills count="1"><fill/></fills><borders count="1"><border/></borders>' +
      '<cellXfs count="2"><xf fontId="0"/><xf fontId="1" numFmtId="3"/></cellXfs></styleSheet>',
  );
  zip.file("xl/calcChain.xml", `<calcChain ${NS}><c r="A4" i="1"/></calcChain>`);
  zip.file("xl/worksheets/sheet1.xml", SHEET1);
  zip.file("xl/worksheets/sheet2.xml", SHEET2);
  const out = await zip.generateAsync({ type: "nodebuffer" });
  return out.toString("base64");
}

export async function loadZip(base64) {
  return JSZip.loadAsync(Buffer.from(base64, "base64"));
}

export async function partText(base64, path) {
  return (await (await loadZip(base64)).file(path)?.async("string")) ?? null;
}

/** inspect 结果按 表名 → ref → cell 索引，便于断言。 */
export async function inspectCells(base64) {
  const { sheets } = await inspectXlsx({ xlsx_base64: base64 });
  return new Map(sheets.map((sheet) => [sheet.name, new Map(sheet.cells.map((cell) => [cell.ref, cell]))]));
}

export function changeSet(ops) {
  return { doc_kind: "xlsx", ops };
}
