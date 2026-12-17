import { describe, expect, it } from "vitest";

import { inspectDocx } from "./docx.mjs";
import { buildDocx } from "./test-fixtures.mjs";

const run = (text, rPr = "") => `<w:r><w:rPr>${rPr}</w:rPr><w:t>${text}</w:t></w:r>`;
const vert = (val) => `<w:vertAlign w:val="${val}"/>`;
const STYLES =
  '<w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/>' +
  `<w:rPr>${vert("superscript")}</w:rPr></w:style>`;

async function runStyles(body) {
  const result = await inspectDocx({ docx_base64: await buildDocx(body, STYLES) });
  return result.blocks[0].runs.map((r) => r.style.vertAlign);
}

describe("上标 / 下标 w:vertAlign（WPS 实测 d1_sizes_in_line、y26）", () => {
  it("直接写的上标 / 下标照写；没写或写 baseline 时不输出", async () => {
    const body = `<w:p>${run("m")}${run("2", vert("superscript"))}${run("H")}${run("2", vert("subscript"))}${run("O", vert("baseline"))}</w:p>`;
    expect(await runStyles(body)).toEqual([undefined, "superscript", undefined, "subscript", undefined]);
  });

  it("沿字符样式继承；run 上写 baseline 取消继承来的上标", async () => {
    const ref = '<w:rStyle w:val="FootnoteReference"/>';
    const body = `<w:p>${run("1", ref)}${run("2", ref + vert("baseline"))}</w:p>`;
    expect(await runStyles(body)).toEqual(["superscript", undefined]);
  });
});
