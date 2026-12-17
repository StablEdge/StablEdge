import { describe, expect, it, vi } from "vitest";

// 会话层只取 readRange / sheetData / sheetLayout 和 registerQueryKind，这里用假会话代替。
const registered = new Map();
vi.mock("./xlsx-session-query.mjs", () => ({
  registerQueryKind: (kind, handler) => registered.set(kind, handler),
}));
vi.mock("./xlsx-session-sheet.mjs", () => ({
  sheetLayout: (session) => ({ autoFilter: session.autoFilter }),
  sheetData: (session) => ({ maxRow: session.maxRow, maxCol: 3 }),
  readRange: (session, _sheetId, range) =>
    session.rows
      .filter((row) => row.r >= range.r0 && row.r <= range.r1)
      .map((row) => ({ r: row.r, cells: row.cells.filter((cell) => cell.c >= range.c0 && cell.c <= range.c1) }))
      .filter((row) => row.cells.length > 0),
}));

await import("./xlsx-session-query-filter.mjs");
const filterValues = registered.get("filterValues");
const filterRows = registered.get("filterRows");

const cell = (c, v) => ({ c, s: 0, t: "s", v });
/** 表头在第 0 行，数据 1..6；第 7..9 行在 autoFilter 范围里但文件没写（空白）。 */
function session(extra = {}) {
  return {
    autoFilter: { startRow: 0, endRow: 9, startCol: 0, endCol: 1 },
    maxRow: 6,
    rows: [
      { r: 0, cells: [cell(0, "城市"), cell(1, "数量")] },
      { r: 1, cells: [cell(0, "北京"), cell(1, "10")] },
      { r: 2, cells: [cell(0, "上海"), cell(1, "2")] },
      { r: 3, cells: [cell(0, "北京")] },
      { r: 5, cells: [cell(0, "Beijing"), cell(1, "")] },
      { r: 6, cells: [cell(0, "上海"), cell(1, "10")] },
    ],
    ...extra,
  };
}

describe("filterValues", () => {
  it("数据区去重计数（不含表头），数字按大小、空白最后；尾部未写的行算空白", () => {
    expect(filterValues(session(), { sheetId: "1", col: 1, limit: 100 })).toEqual({
      values: [
        { text: "2", count: 1 },
        { text: "10", count: 2 },
        { text: "", count: 6 },
      ],
      truncated: false,
    });
  });

  it("search 不分大小写，limit 截断时 truncated", () => {
    expect(filterValues(session(), { sheetId: "1", col: 0, search: "bei", limit: 10 }).values).toEqual([
      { text: "Beijing", count: 1 },
    ]);
    expect(filterValues(session(), { sheetId: "1", col: 0, limit: 1 })).toMatchObject({ truncated: true });
  });

  it("没有 autoFilter 返回空", () => {
    expect(filterValues(session({ autoFilter: null }), { sheetId: "1", col: 0, limit: 10 })).toEqual({
      values: [],
      truncated: false,
    });
  });
});

describe("filterRows", () => {
  it("按列「且」放行；表头和范围外的行永远可见，相邻行并段", () => {
    const result = filterRows(session(), {
      sheetId: "1",
      filters: [
        { col: 0, values: ["北京", "上海"], blanks: false },
        { col: 1, values: ["10"], blanks: false },
      ],
    });
    expect(result.visibleRows).toEqual([
      { start: 0, end: 1 },
      { start: 6, end: 6 },
      { start: 10, end: 1_048_575 },
    ]);
  });

  it("blanks 放行空白格（含尾部未写的行）；values 为 null 放行全部非空", () => {
    const result = filterRows(session(), { sheetId: "1", filters: [{ col: 1, values: null, blanks: true }] });
    expect(result.visibleRows).toEqual([{ start: 0, end: 1_048_575 }]);
    const onlyBlank = filterRows(session(), { sheetId: "1", filters: [{ col: 1, values: [], blanks: true }] });
    expect(onlyBlank.visibleRows).toEqual([
      { start: 0, end: 0 },
      { start: 3, end: 5 },
      { start: 7, end: 1_048_575 },
    ]);
  });

  it("没有条件或没有 autoFilter 时整表可见", () => {
    const all = [{ start: 0, end: 1_048_575 }];
    expect(filterRows(session(), { sheetId: "1", filters: [] }).visibleRows).toEqual(all);
    const noAf = session({ autoFilter: null });
    expect(filterRows(noAf, { sheetId: "1", filters: [{ col: 0, values: [], blanks: false }] }).visibleRows).toEqual(all);
  });
});
