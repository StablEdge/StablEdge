import { readFileSync } from "node:fs";
import JSZip from "jszip";

const path = process.argv[2];
const zip = await JSZip.loadAsync(readFileSync(path));
const docXml = await zip.file("word/document.xml").async("string");
const stylesXml = (await zip.file("word/styles.xml")?.async("string")) ?? "";

const firstTbl = docXml.match(/<w:tbl(?:\s[^>]*)?>[\s\S]*?<\/w:tbl>/)?.[0] ?? "";
const tblPr = firstTbl.match(/<w:tblPr(?:\s[^>]*)?>[\s\S]*?<\/w:tblPr>/)?.[0] ?? "";
console.log("=== first table tblPr ===");
console.log(tblPr);

const styleId = tblPr.match(/<w:tblStyle\b[^>]*w:val="([^"]+)"/)?.[1];
console.log("=== tblStyle id ===", styleId);

if (styleId) {
  const styleXml =
    stylesXml.match(new RegExp(`<w:style\\b[^>]*w:styleId="${styleId}"[^>]*>[\\s\\S]*?<\\/w:style>`))?.[0] ??
    "";
  console.log("=== style def (full) ===");
  console.log(styleXml);
}

// Inspect first table rows/cells for direct props
const rows = [...firstTbl.matchAll(/<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>/g)].slice(0, 2);
rows.forEach((r, ri) => {
  console.log(`=== row ${ri} tcPr samples ===`);
  const cells = [...r[0].matchAll(/<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g)].slice(0, 3);
  cells.forEach((c, ci) => {
    const tcPr = c[0].match(/<w:tcPr(?:\s[^>]*)?>[\s\S]*?<\/w:tcPr>/)?.[0] ?? "(none)";
    console.log(`  cell ${ci}:`, tcPr);
  });
});

// grid
const grid = firstTbl.match(/<w:tblGrid(?:\s[^>]*)?>[\s\S]*?<\/w:tblGrid>/)?.[0] ?? "(none)";
console.log("=== tblGrid ===");
console.log(grid);
