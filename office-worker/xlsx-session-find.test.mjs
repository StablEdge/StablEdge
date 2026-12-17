import { describe, expect, it, vi } from "vitest";

// 会话层只取三个函数：readRange / sheetData（批 1 的 xlsx-session-sheet.mjs，find 直接从这里 import）和
// registerQueryKind。这里用假会话代替。
const registered = new Map();
vi.mock("./xlsx-session-query.mjs", () => ({
  registerQueryKind: (kind, handler) => registered.set(kind, handler),
}));
vi.mock("./xlsx-session-sheet.mjs", () => ({
  sheetData: (session, sheetId) => session.data[sheetId].bounds,
  readRange: (session, sheetId, range) => {
    session.calls.push({ sheetId, ...range });
    return session.data[sheetId].rows
      .filter((row) => row.r >= range.r0 && row.r <= range.r1)
      .map((row) => ({ r: row.r, cells: row.cells.filter((cell) => cell.c >= range.c0 && cell.c <= range.c1) }))
      .filter((row) => row.cells.length > 0);
  },
}));

const { FIND_DEFAULT_LIMIT, findInSession, makeCellMatcher, normalizeFindQuery, scanBounds } = await import(
  "./xlsx-session-find.mjs"
);

const s = (c, v, extra = {}) => ({ c, s: 0, t: "s", v, ...extra });
function fakeSession() {
  return {
    calls: [],
    sheets: [
      { sheetId: "1", name: "数据", visibility: "visible" },
      { sheetId: "2", name: "汇总", visibility: "visible" },
      { sheetId: "3", name: "隐藏", visibility: "hidden" },
    ],
    data: {
      1: {
        bounds: { maxRow: 450, maxCol: 3 },
        rows: [
          { r: 0, cells: [s(1, "北京"), s(0, "城市")] },
          { r: 3, cells: [s(0, "北京市"), { c: 2, s: 1, t: "n", v: "12.30%", e: "0.123", n: 0.123 }] },
          { r: 5, cells: [{ c: 1, s: 0, t: "n", v: "300", n: 300, f: "SUM(B2:B4)" }, { c: 3, s: 0, t: "img", v: "北京", img: "m1" }] },
          { r: 420, cells: [s(2, "BEIJING")] },
        ],
      },
      2: { bounds: { maxRow: 1, maxCol: 1 }, rows: [{ r: 1, cells: [s(0, "北京")] }] },
      3: { bounds: { maxRow: 0, maxCol: 0 }, rows: [{ r: 0, cells: [s(0, "北京")] }] },
      4: { bounds: { maxRow: -1, maxCol: -1 }, rows: [] },
    },
  };
}
const q = (over = {}) => ({ kind: "find", sheetId: null, range: null, text: "北京", matchCase: false, wholeCell: false, lookIn: "values", limit: 1000, ...over });

describe("find query", () => {
  it("在 import 时登记为 find", () => {
    expect(registered.get("find")).toBe(findInSession);
  });

  it("整个工作簿按 表 → 行 → 列 排序，跳过单元格内图片", () => {
    const res = findInSession(fakeSession(), q());
    expect(res).toEqual({
      hits: [
        { sheetId: "1", r: 0, c: 1 },
        { sheetId: "1", r: 3, c: 0 },
        { sheetId: "2", r: 1, c: 0 },
      ],
      total: 3,
      truncated: false,
    });
  });

  it("单元格匹配只认整格相等；区分大小写", () => {
    expect(findInSession(fakeSession(), q({ wholeCell: true })).hits).toHaveLength(2);
    expect(findInSession(fakeSession(), q({ text: "beijing" })).hits).toEqual([{ sheetId: "1", r: 420, c: 2 }]);
    expect(findInSession(fakeSession(), q({ text: "beijing", matchCase: true })).total).toBe(0);
  });

  it("lookIn=formulas 比公式和编辑原值，values 比显示值", () => {
    expect(findInSession(fakeSession(), q({ text: "=sum(", lookIn: "formulas" })).hits).toEqual([{ sheetId: "1", r: 5, c: 1 }]);
    expect(findInSession(fakeSession(), q({ text: "=sum(" })).total).toBe(0);
    expect(findInSession(fakeSession(), q({ text: "0.123", lookIn: "formulas" })).total).toBe(1);
    expect(findInSession(fakeSession(), q({ text: "12.30%" })).total).toBe(1);
    expect(findInSession(fakeSession(), q({ text: "12.30%", lookIn: "formulas" })).total).toBe(0);
  });

  it("数到 limit 就停并标 truncated，后面的段不再读", () => {
    const session = fakeSession();
    const res = findInSession(session, q({ limit: 1 }));
    expect(res).toEqual({ hits: [{ sheetId: "1", r: 0, c: 1 }], total: 1, truncated: true });
    expect(session.calls).toHaveLength(1);
  });

  it("恰好等于 limit 时不算截断", () => {
    expect(findInSession(fakeSession(), q({ limit: 3 })).truncated).toBe(false);
  });

  it("给了 sheetId 和 range 只查这一片，按 BLOCK_ROWS 分段读", () => {
    const session = fakeSession();
    const res = findInSession(session, q({ sheetId: "1", range: { r0: 3, c0: 0, r1: 420, c1: 1 }, text: "北京" }));
    expect(res.hits).toEqual([{ sheetId: "1", r: 3, c: 0 }]);
    expect(session.calls.every((call) => call.c0 === 0 && call.c1 === 1)).toBe(true);
    expect(session.calls.length).toBeGreaterThan(1);
    expect(session.calls[0].r0).toBe(3);
  });

  it("整簿查找跳过隐藏的表，指定 sheetId 时照查", () => {
    const session = fakeSession();
    findInSession(session, q());
    expect(session.calls.some((call) => call.sheetId === "3")).toBe(false);
    expect(findInSession(fakeSession(), q({ sheetId: "3" })).hits).toEqual([{ sheetId: "3", r: 0, c: 0 }]);
  });

  it("scanBounds：空表（-1）不扫；整列选区按 maxRow 截尾；选区在数据外不扫", () => {
    expect(scanBounds({ maxRow: -1, maxCol: -1 }, null)).toBeNull();
    expect(scanBounds({ maxRow: 9, maxCol: 3 }, null)).toEqual({ r0: 0, c0: 0, r1: 9, c1: 3 });
    expect(scanBounds({ maxRow: 9, maxCol: 3 }, { r0: 0, c0: 1, r1: 1048575, c1: 1 })).toEqual({ r0: 0, c0: 1, r1: 9, c1: 1 });
    expect(scanBounds({ maxRow: 9, maxCol: 3 }, { r0: 20, c0: 0, r1: 30, c1: 3 })).toBeNull();
  });

  it("空表不调 readRange", () => {
    const session = fakeSession();
    session.sheets.push({ sheetId: "4", name: "空", visibility: "visible" });
    findInSession(session, q({ sheetId: "4" }));
    expect(session.calls).toHaveLength(0);
  });

  it("不换行空格和普通空格互相命中（和 officeFindMatch.ts 一致）", () => {
    const match = makeCellMatcher({ text: "a\u00a0b", matchCase: false, wholeCell: true });
    expect(match("A B")).toBe(true);
    expect(match("a\u202fb")).toBe(true);
    expect(makeCellMatcher({ text: "a b", matchCase: true, wholeCell: false })("xa\u00a0by")).toBe(true);
  });

  it("空字符串直接返回，不读表", () => {
    const session = fakeSession();
    expect(findInSession(session, q({ text: "" }))).toEqual({ hits: [], total: 0, truncated: false });
    expect(session.calls).toHaveLength(0);
  });

  it("入参不合法抛 OFFICE_OP_INVALID，表不存在抛 OFFICE_SHEET_NOT_FOUND", () => {
    expect(() => normalizeFindQuery(q({ text: 1 }))).toThrow(expect.objectContaining({ code: "OFFICE_OP_INVALID" }));
    expect(() => normalizeFindQuery(q({ text: "x".repeat(256) }))).toThrow(expect.objectContaining({ code: "OFFICE_OP_INVALID" }));
    expect(() => normalizeFindQuery(q({ range: { r0: 0, c0: 0, r1: 1, c1: 1 } }))).toThrow(expect.objectContaining({ code: "OFFICE_OP_INVALID" }));
    expect(() => normalizeFindQuery(q({ sheetId: "1", range: { r0: 2, c0: 0, r1: 1, c1: 1 } }))).toThrow(expect.objectContaining({ code: "OFFICE_OP_INVALID" }));
    expect(() => normalizeFindQuery(q({ lookIn: "comments" }))).toThrow(expect.objectContaining({ code: "OFFICE_OP_INVALID" }));
    expect(() => findInSession(fakeSession(), q({ sheetId: "9" }))).toThrow(expect.objectContaining({ code: "OFFICE_SHEET_NOT_FOUND" }));
  });

  it("limit 缺省 1000，上限 10000", () => {
    expect(normalizeFindQuery(q({ limit: undefined })).limit).toBe(FIND_DEFAULT_LIMIT);
    expect(normalizeFindQuery(q({ limit: 50000 })).limit).toBe(10000);
  });
});
