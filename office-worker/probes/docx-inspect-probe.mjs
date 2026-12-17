import { readFileSync } from "node:fs";
import { inspectDocx } from "../docx.mjs";

const path = process.argv[2];
const buf = readFileSync(path);
const result = await inspectDocx({ docx_base64: buf.toString("base64") });

console.log("page:", JSON.stringify(result.page));
console.log("blocks:", result.blocks.length, "images:", result.images.length);
for (const block of result.blocks.slice(0, 12)) {
  if (block.kind === "paragraph") {
    console.log(
      "P",
      block.id,
      JSON.stringify(block.style),
      "| firstRun:",
      JSON.stringify(block.runs[0]?.style ?? null),
      "| text:",
      block.text.slice(0, 24),
    );
  } else {
    console.log("T", block.id, "rows:", block.rows.length, "cols:", block.rows[0]?.cells.length);
    block.rows.slice(0, 4).forEach((row, ri) => {
      console.log(
        `  r${ri}c0:`,
        row.cells[0]?.text.slice(0, 10),
        JSON.stringify(row.cells[0]?.style ?? null),
      );
    });
  }
}
