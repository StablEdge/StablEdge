/**
 * 排序时批注 / 旧式批注框 / 线程批注 / 单格超链接跟着行走（用户 11-19 定 Q477：保存不能丢批注，也不能挂错格）。
 * 现有夹具没有批注，这里用内存部件直接拼最小的 sheet + rels + 批注部件。
 */

import { describe, expect, it } from "vitest";
import { sortRange } from "./xlsx-op-sort.mjs";
import { moveCellRef, permuteSheetNotes } from "./xlsx-op-structure-parts.mjs";
import { replaceOpenAttrValue } from "./xlsx-sheet-rows.mjs";

const SHEET = "xl/worksheets/sheet1.xml";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const MS_REL = "http://schemas.microsoft.com/office/2017/10/relationships";

const numCell = (ref, v) => `<c r="${ref}"><v>${v}</v></c>`;
const sheetXml = (rows, tail = "") =>
  `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheetData>${rows}</sheetData>${tail}</worksheet>`;
const vmlNote = (row, col) =>
  `<v:shape type="#_x0000_t202"><x:ClientData ObjectType="Note"><x:Anchor>1, 15, ${row}, 2, 3, 15, ${row + 3}, 16</x:Anchor><x:Row>${row}</x:Row><x:Column>${col}</x:Column></x:ClientData></v:shape>`;

function fakeParts() {
  const files = new Map([
    [
      SHEET,
      sheetXml(
        `<row r="1">${numCell("A1", 10)}${numCell("B1", 1)}</row><row r="2">${numCell("A2", 30)}${numCell("B2", 2)}</row><row r="3">${numCell("A3", 20)}${numCell("B3", 3)}</row>`,
        `<hyperlinks><hyperlink ref="A1" r:id="rId9"/><hyperlink ref="C1" r:id="rId8"/></hyperlinks>`,
      ),
    ],
    [
      "xl/worksheets/_rels/sheet1.xml.rels",
      `<Relationships><Relationship Id="rId1" Type="${REL}/comments" Target="../comments1.xml"/><Relationship Id="rId2" Type="${REL}/vmlDrawing" Target="../drawings/vmlDrawing1.vml"/><Relationship Id="rId3" Type="${MS_REL}/threadedComment" Target="../threadedComments/threadedComment1.xml"/></Relationships>`,
    ],
    ["xl/comments1.xml", `<comments><commentList><comment ref="A1" authorId="0"><text><t>十</t></text></comment><comment ref="C2" authorId="0"><text><t>区外</t></text></comment></commentList></comments>`],
    ["xl/drawings/vmlDrawing1.vml", `<xml>${vmlNote(0, 0)}${vmlNote(1, 2)}</xml>`],
    ["xl/threadedComments/threadedComment1.xml", `<ThreadedComments><threadedComment ref="A1" id="{1}"><text>十</text></threadedComment></ThreadedComments>`],
  ]);
  const writes = [];
  return {
    files,
    writes,
    parts: {
      has: (path) => files.has(path),
      read: (path) => files.get(path) ?? null,
      write: (path, data) => {
        writes.push(path);
        if (data === null) files.delete(path);
        else files.set(path, String(data));
      },
      list: () => [...files.keys()],
      sheets: () => [{ sheetId: "1", name: "数据", part: SHEET }],
      sheetPart: (sheetId) => (String(sheetId) === "1" ? SHEET : null),
    },
  };
}

const ctx = { resolveSheetId: (ref) => String(ref) };

describe("moveCellRef", () => {
  const box = { top: 1, bottom: 3, left: 1, right: 2 };
  const rowMap = new Map([[1, 3], [2, 1], [3, 2]]);
  it("区域内的单格换到新行，区域外和区域地址原样", () => {
    expect(moveCellRef("A1", box, rowMap)).toBe("A3");
    expect(moveCellRef("B2", box, rowMap)).toBe("B1");
    expect(moveCellRef("C1", box, rowMap)).toBe("C1");
    expect(moveCellRef("A5", box, rowMap)).toBe("A5");
    expect(moveCellRef("A1:B2", box, rowMap)).toBe("A1:B2");
  });
});

describe("replaceOpenAttrValue", () => {
  it("原位只换值，属性顺序不变；没有这个属性时追加", () => {
    expect(replaceOpenAttrValue('<comment ref="A1" authorId="0">', "ref", "A3")).toBe('<comment ref="A3" authorId="0">');
    expect(replaceOpenAttrValue('<hyperlink ref="A1" r:id="rId9"/>', "ref", "$B$2")).toBe('<hyperlink ref="$B$2" r:id="rId9"/>');
    expect(replaceOpenAttrValue('<hyperlink r:id="rId9"/>', "ref", "A3")).toBe('<hyperlink r:id="rId9" ref="A3"/>');
  });
});

describe("permuteSheetNotes", () => {
  it("三类批注部件都跟着行走，区域外的不动", () => {
    const { parts, files } = fakeParts();
    permuteSheetNotes(parts, SHEET, { top: 1, bottom: 3, left: 1, right: 2 }, new Map([[1, 3], [2, 1], [3, 2]]));
    expect(files.get("xl/comments1.xml")).toContain('<comment ref="A3"');
    expect(files.get("xl/comments1.xml")).toContain('<comment ref="C2"');
    expect(files.get("xl/threadedComments/threadedComment1.xml")).toContain('<threadedComment ref="A3"');
    const vml = files.get("xl/drawings/vmlDrawing1.vml");
    expect(vml).toContain("<x:Anchor>1, 15, 2, 2, 3, 15, 5, 16</x:Anchor><x:Row>2</x:Row><x:Column>0</x:Column>");
    expect(vml).toContain("<x:Row>1</x:Row><x:Column>2</x:Column>");
  });
});

describe("xlsx_sort_range 带批注", () => {
  it("降序后 A1 的批注、超链接跟着 10 走到第 3 行", () => {
    const { parts, files } = fakeParts();
    sortRange(parts, { kind: "xlsx_sort_range", sheet_id: "1", range: "A1:B3", keys: [{ col: "A", descending: true }] }, ctx);
    const sheet = files.get(SHEET);
    expect(sheet).toMatch(/<row r="3"[^>]*>.*<c r="A3"[^>]*><v>10<\/v>/);
    expect(sheet).toContain('<hyperlink ref="A3" r:id="rId9"/>');
    expect(sheet).toContain('<hyperlink ref="C1" r:id="rId8"/>');
    expect(files.get("xl/comments1.xml")).toContain('<comment ref="A3"');
    expect(files.get("xl/threadedComments/threadedComment1.xml")).toContain('<threadedComment ref="A3"');
  });

  it("已经有序时一个部件都不写", () => {
    const { parts, writes } = fakeParts();
    sortRange(parts, { kind: "xlsx_sort_range", sheet_id: "1", range: "B1:B3", keys: [{ col: "B" }] }, ctx);
    expect(writes).toEqual([]);
  });
});
