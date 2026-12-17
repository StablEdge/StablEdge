/**
 * 会话表清单随 workbook 改动重读（批 1，A.8 11-20 17:3x）：新建 / 改名 / 删表经 replacePart 写进覆盖表后，
 * session.sheets 和 query kind "sheets" 都给新清单；sheetId 稳定；原地换底稿的赋值仍然生效。
 */

import { describe, expect, it } from "vitest";
import { createSessionRecord, replacePart } from "./xlsx-session-core.mjs";
import { runQuery } from "./xlsx-session-query.mjs";
import "./xlsx-session-query-sheets.mjs";
import { readSheetList } from "./xlsx-session-sheet-list.mjs";
import { WORKBOOK_PATH, WORKBOOK_RELS_PATH } from "./xlsx-xml.mjs";

const REL_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet";

function workbookXml(sheets) {
  const items = sheets
    .map(([sheetId, name, state]) => {
      const stateAttr = state ? ` state="${state}"` : "";
      return `<sheet name="${name}" sheetId="${sheetId}"${stateAttr} r:id="rId${sheetId}"/>`;
    })
    .join("");
  return `<workbook><sheets>${items}</sheets></workbook>`;
}

function relsXml(sheetIds) {
  const items = sheetIds
    .map((id) => `<Relationship Id="rId${id}" Type="${REL_TYPE}" Target="worksheets/sheet${id}.xml"/>`)
    .join("");
  return `<Relationships>${items}</Relationships>`;
}

function sessionWith(sheets) {
  const session = createSessionRecord({
    path: "C:/w/book.xlsx",
    fileHash: "hash",
    zip: null,
    sheets: [],
    styles: [{}],
    meta: {},
  });
  replacePart(session, WORKBOOK_PATH, workbookXml(sheets));
  replacePart(session, WORKBOOK_RELS_PATH, relsXml(sheets.map(([id]) => id)));
  return session;
}

const names = (session) => session.sheets.map(({ sheetId, name }) => `${sheetId}:${name}`);

describe("会话表清单", () => {
  it("改了 workbook 后按覆盖表重读，sheetId 不变", () => {
    const session = sessionWith([["1", "A"], ["2", "B"]]);
    expect(names(session)).toEqual(["1:A", "2:B"]);

    replacePart(session, WORKBOOK_PATH, workbookXml([["1", "改名"], ["2", "B"], ["5", "新表"]]));
    replacePart(session, WORKBOOK_RELS_PATH, relsXml(["1", "2", "5"]));
    expect(names(session)).toEqual(["1:改名", "2:B", "5:新表"]);
    expect(session.sheets[2].path).toBe("xl/worksheets/sheet5.xml");

    replacePart(session, WORKBOOK_PATH, workbookXml([["2", "B"], ["5", "新表", "hidden"]]));
    expect(names(session)).toEqual(["2:B", "5:新表"]);
    expect(session.sheets[1].visibility).toBe("hidden");
  });

  it("workbook 被删时保留上一份清单", () => {
    const session = sessionWith([["1", "A"]]);
    expect(names(session)).toEqual(["1:A"]);
    replacePart(session, WORKBOOK_PATH, null);
    expect(names(session)).toEqual(["1:A"]);
  });

  it("直接赋值（原地换底稿）覆盖待重读标记", () => {
    const session = sessionWith([["1", "A"]]);
    replacePart(session, WORKBOOK_PATH, workbookXml([["9", "Z"]]));
    session.sheets = [{ sheetId: "3", name: "C", path: "x", index: 0, visibility: "visible" }];
    expect(names(session)).toEqual(["3:C"]);
  });

  it('query kind "sheets" 只给 sheetId / name / visibility', async () => {
    const session = sessionWith([["1", "A"], ["2", "B", "veryHidden"]]);
    const result = await runQuery(session, { kind: "sheets" });
    expect(result).toEqual({
      kind: "sheets",
      sheets: [
        { sheetId: "1", name: "A", visibility: "visible" },
        { sheetId: "2", name: "B", visibility: "veryHidden" },
      ],
    });
  });

  it("readSheetList 读不到 workbook 返回 null", () => {
    expect(readSheetList(() => "")).toBeNull();
  });
});
