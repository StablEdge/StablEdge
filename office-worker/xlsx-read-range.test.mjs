import { beforeEach, describe, expect, it, vi } from "vitest";

const sessionApi = vi.hoisted(() => ({
  openSessionForPath: vi.fn(),
  ensureSheetSource: vi.fn(),
  readRange: vi.fn(),
  closeSession: vi.fn(),
}));
vi.mock("./xlsx-session.mjs", () => sessionApi);

const {
  READ_RANGE_MAX_CELLS,
  a1ToRange,
  clampRange,
  findSheet,
  handleReadRangeQuery,
  rangeToA1,
  readXlsxRange,
} = await import("./xlsx-read-range.mjs");
const { runQuery } = await import("./xlsx-session-query.mjs");

const SHEETS = [
  { sheetId: "s1", name: "Data", path: "xl/worksheets/sheet1.xml", index: 0 },
  { sheetId: "s2", name: "汇总", path: "xl/worksheets/sheet2.xml", index: 1 },
];
const ROWS = [{ r: 0, cells: [{ c: 0, s: 0, t: "n", v: "1", n: 1 }] }];

beforeEach(() => {
  vi.clearAllMocks();
  sessionApi.openSessionForPath.mockResolvedValue({ id: "xs-1", sheets: SHEETS });
  sessionApi.readRange.mockReturnValue(ROWS);
});

describe("a1ToRange / rangeToA1", () => {
  it("单格、区间、绝对引用、小写、反向都换成 0 基归一化区间", () => {
    expect(a1ToRange("A1")).toEqual({ r0: 0, c0: 0, r1: 0, c1: 0 });
    expect(a1ToRange("b2:d10")).toEqual({ r0: 1, c0: 1, r1: 9, c1: 3 });
    expect(a1ToRange("$D$10:$B$2")).toEqual({ r0: 1, c0: 1, r1: 9, c1: 3 });
  });

  it("不是地址或越界返回 null", () => {
    expect(a1ToRange("")).toBeNull();
    expect(a1ToRange("Sheet1!A1")).toBeNull();
    expect(a1ToRange("A0")).toBeNull();
    expect(a1ToRange("XFE1")).toBeNull();
    expect(a1ToRange("A1048577")).toBeNull();
  });

  it("回写成 A1 地址，单格不写冒号", () => {
    expect(rangeToA1({ r0: 0, c0: 0, r1: 0, c1: 0 })).toBe("A1");
    expect(rangeToA1({ r0: 1, c0: 26, r1: 9, c1: 27 })).toBe("AA2:AB10");
  });
});

describe("clampRange", () => {
  it("没超上限原样返回", () => {
    const range = { r0: 0, c0: 0, r1: 9, c1: 9 };
    expect(clampRange(range, 100)).toEqual({ range, truncated: false });
  });

  it("超了按整行截断", () => {
    expect(clampRange({ r0: 5, c0: 0, r1: 999, c1: 9 }, 100)).toEqual({
      range: { r0: 5, c0: 0, r1: 14, c1: 9 },
      truncated: true,
    });
  });

  it("一行就超的再按列截断", () => {
    expect(clampRange({ r0: 0, c0: 2, r1: 50, c1: 500 }, 100)).toEqual({
      range: { r0: 0, c0: 2, r1: 0, c1: 101 },
      truncated: true,
    });
  });
});

describe("findSheet", () => {
  const session = { sheets: SHEETS };

  it("按 sheetId、表名（不区分大小写）找，不传取第一张", () => {
    expect(findSheet(session, "s2").name).toBe("汇总");
    expect(findSheet(session, "data").sheetId).toBe("s1");
    expect(findSheet(session, undefined).sheetId).toBe("s1");
  });

  it("找不到报 OFFICE_SHEET_NOT_FOUND 并列出表名", () => {
    expect(() => findSheet(session, "Nope")).toThrow(expect.objectContaining({ code: "OFFICE_SHEET_NOT_FOUND" }));
    expect(() => findSheet(session, "Nope")).toThrow(/Data, 汇总/);
  });
});

describe("query kind readRange", () => {
  it("登记到 query 分发，结果带 kind 和 rows", async () => {
    const range = { r0: 0, c0: 0, r1: 3, c1: 3 };
    const result = await runQuery({ id: "xs-1" }, { kind: "readRange", sheetId: "s1", range });
    expect(result).toEqual({ kind: "readRange", rows: ROWS });
    expect(sessionApi.readRange).toHaveBeenCalledWith({ id: "xs-1" }, "s1", range);
  });

  it("区间不合法或超过上限报 OFFICE_OP_INVALID", () => {
    const bad = { r0: 3, c0: 0, r1: 1, c1: 0 };
    expect(() => handleReadRangeQuery({}, { sheetId: "s1", range: bad })).toThrow(
      expect.objectContaining({ code: "OFFICE_OP_INVALID" }),
    );
    const huge = { r0: 0, c0: 0, r1: READ_RANGE_MAX_CELLS, c1: 0 };
    expect(() => handleReadRangeQuery({}, { sheetId: "s1", range: huge })).toThrow(
      expect.objectContaining({ code: "OFFICE_OP_INVALID" }),
    );
  });
});

describe("readXlsxRange（Agent 入口）", () => {
  it("开临时会话、按表名读、用完关掉", async () => {
    const result = await readXlsxRange({ path: "C:/a.xlsx", tmpDir: "C:/tmp", sheet: "汇总", range: "A1:B2" });
    expect(sessionApi.openSessionForPath).toHaveBeenCalledWith("C:/a.xlsx", { tmpDir: "C:/tmp" });
    expect(sessionApi.ensureSheetSource).toHaveBeenCalledWith(expect.anything(), "s2");
    expect(sessionApi.ensureSheetSource.mock.invocationCallOrder[0]).toBeLessThan(
      sessionApi.readRange.mock.invocationCallOrder[0],
    );
    expect(sessionApi.readRange).toHaveBeenCalledWith(expect.anything(), "s2", { r0: 0, c0: 0, r1: 1, c1: 1 });
    expect(sessionApi.closeSession).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      sheetId: "s2",
      sheetName: "汇总",
      sheets: ["Data", "汇总"],
      range: "A1:B2",
      requested: "A1:B2",
      truncated: false,
      rows: ROWS,
    });
  });

  it("超上限时截断并标 truncated", async () => {
    const result = await readXlsxRange({ path: "p", tmpDir: "t", range: `A1:A${READ_RANGE_MAX_CELLS + 5}` });
    expect(result.truncated).toBe(true);
    expect(result.range).toBe(`A1:A${READ_RANGE_MAX_CELLS}`);
    expect(result.requested).toBe(`A1:A${READ_RANGE_MAX_CELLS + 5}`);
  });

  it("地址不合法时不开会话；表找不到时也会关会话", async () => {
    await expect(readXlsxRange({ path: "p", tmpDir: "t", range: "nope" })).rejects.toMatchObject({
      code: "OFFICE_OP_INVALID",
    });
    expect(sessionApi.openSessionForPath).not.toHaveBeenCalled();
    await expect(readXlsxRange({ path: "p", tmpDir: "t", sheet: "X", range: "A1" })).rejects.toMatchObject({
      code: "OFFICE_SHEET_NOT_FOUND",
    });
    expect(sessionApi.closeSession).toHaveBeenCalledTimes(1);
  });
});
