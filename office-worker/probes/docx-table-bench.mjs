// 一次性探针：200 行 × 6 列表格的 inspect 耗时与表格部分 JSON 载荷。
// 用法：node office-worker/probes/docx-table-bench.mjs [行数] [列数] [轮数]
import { Buffer } from "node:buffer";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { inspectDocx } from "../docx.mjs";
import { buildDocx } from "../test-fixtures.mjs";

const rows = Number(process.argv[2]) || 200;
const cols = Number(process.argv[3]) || 6;
const rounds = Number(process.argv[4]) || 15;

const cell = (r, c) =>
  `<w:tc><w:tcPr><w:tcW w:w="1500" w:type="dxa"/></w:tcPr><w:p><w:pPr><w:jc w:val="center"/></w:pPr>` +
  `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">R${r} </w:t></w:r><w:r><w:t>C${c} 单元格文字</w:t></w:r></w:p></w:tc>`;
const grid = Array.from({ length: cols }, () => '<w:gridCol w:w="1500"/>').join("");
const trs = Array.from({ length: rows }, (_, r) => `<w:tr>${Array.from({ length: cols }, (_, c) => cell(r, c)).join("")}</w:tr>`);
const body = `<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/><w:tblLook w:firstRow="1"/></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${trs.join("")}</w:tbl>`;
const styles = '<w:style w:type="table" w:styleId="Grid"><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4"/></w:tblBorders></w:tblPr></w:style>';
const docx_base64 = await buildDocx(body, styles);

const times = [];
let model;
for (let i = 0; i < rounds; i += 1) {
  const t0 = performance.now();
  model = await inspectDocx({ docx_base64 });
  times.push(performance.now() - t0);
}
times.sort((a, b) => a - b);
const table = model.blocks[0];
const withoutParagraphs = {
  ...table,
  rows: table.rows.map((row) => ({
    ...row,
    cells: row.cells.map((cell) => {
      const rest = { ...cell };
      delete rest.paragraphs;
      return rest;
    }),
  })),
};
const bytes = (value) => Buffer.byteLength(JSON.stringify(value));
process.stdout.write(
  `${JSON.stringify({
    rows,
    cols,
    rounds,
    medianMs: Number(times[Math.floor(times.length / 2)].toFixed(1)),
    minMs: Number(times[0].toFixed(1)),
    tableBytes: bytes(table),
    tableBytesWithoutCellParagraphs: bytes(withoutParagraphs),
  })}\n`,
);
