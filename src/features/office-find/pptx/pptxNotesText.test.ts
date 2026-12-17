// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { parseNotesParagraphs } from "./pptxNotesText";

const NS =
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';

function sp(phType: string | null, ...paragraphs: string[]): string {
  const ph = phType === null ? "" : `<p:nvPr><p:ph${phType ? ` type="${phType}"` : ""}/></p:nvPr>`;
  return `<p:sp><p:nvSpPr>${ph}</p:nvSpPr><p:txBody>${paragraphs.join("")}</p:txBody></p:sp>`;
}

describe("parseNotesParagraphs", () => {
  it("只取正文占位符的段落，换行保留，空段去掉", () => {
    const xml = `<p:notes ${NS}><p:cSld><p:spTree>
      ${sp("sldImg", "<a:p><a:r><a:t>缩略图</a:t></a:r></a:p>")}
      ${sp("body", "<a:p><a:r><a:t>第一</a:t></a:r><a:br/><a:r><a:t>行</a:t></a:r></a:p>", "<a:p/>", "<a:p><a:r><a:t>第二段</a:t></a:r></a:p>")}
      ${sp("sldNum", "<a:p><a:fld><a:t>3</a:t></a:fld></a:p>")}
      ${sp(null, "<a:p><a:r><a:t>普通文本框</a:t></a:r></a:p>")}
    </p:spTree></p:cSld></p:notes>`;
    expect(parseNotesParagraphs(xml)).toEqual(["第一\n行", "第二段"]);
  });
});
