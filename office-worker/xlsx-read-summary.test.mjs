import { beforeEach, describe, expect, it, vi } from "vitest";

const sessionApi = vi.hoisted(() => ({
  openSessionForPath: vi.fn(),
  ensureSheetSource: vi.fn(),
  sheetLayout: vi.fn(),
  readRange: vi.fn(),
  closeSession: vi.fn(),
}));
vi.mock("./xlsx-session.mjs", () => sessionApi);

const { READ_SUMMARY_MAX_CELLS, READ_SUMMARY_MAX_MERGES, READ_SUMMARY_SCAN_ROWS, firstCells, readXlsxSummary } =
  await import("./xlsx-read-summary.mjs");

const SHEETS = [
  { sheetId: "s1", name: "Data", visibility: "visible" },
  { sheetId: "s2", name: "汇总", visibility: "hidden" },
];

/** 假的 readRange：按 rows（r → cells）回给定区间里的行，行列都按区间过滤（同真 readRange）。 */
function fakeRows(rows) {
  return (_session, _sheetId, { r0, r1, c0, c1 }) =>
    rows
      .filter((row) => row.r >= r0 && row.r <= r1)
      .map((row) => ({ r: row.r, cells: row.cells.filter((cell) => cell.c >= c0 && cell.c <= c1) }));
}

const cell = (c, v, f) => ({ c, s: 0, t: "n", v, ...(f ? { f } : {}) });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("firstCells", () => {
  it("按行、列顺序取有值或有公式的格，跳过只有样式的格", () => {
    sessionApi.readRange.mockImplementation(
      fakeRows([
        { r: 0, cells: [cell(0, "Name"), cell(1, ""), cell(2, "6", "SUM(A1:A3)")] },
        { r: 2, cells: [cell(1, "x")] },
      ]),
    );
    const out = firstCells({}, "s1", { rowCount: 3, colCount: 3 });
    expect(out).toEqual({
      cells: [
        { ref: "A1", value: "Name", formula: null },
        { ref: "C1", value: "6", formula: "SUM(A1:A3)" },
        { ref: "B3", value: "x", formula: null },
      ],
      truncated: false,
    });
  });

  it("够数就停并标 truncated，不再往下读", () => {
    const rows = Array.from({ length: READ_SUMMARY_SCAN_ROWS * 3 }, (_, r) => ({ r, cells: [cell(0, String(r))] }));
    sessionApi.readRange.mockImplementation(fakeRows(rows));
    const out = firstCells({}, "s1", { rowCount: rows.length, colCount: 1 }, 5);
    expect(out.truncated).toBe(true);
    expect(out.cells.map((c) => c.ref)).toEqual(["A1", "A2", "A3", "A4", "A5"]);
    expect(sessionApi.readRange).toHaveBeenCalledTimes(1);
  });

  it("空表不读", () => {
    expect(firstCells({}, "s1", { rowCount: 0, colCount: 0 })).toEqual({ cells: [], truncated: false });
    expect(sessionApi.readRange).not.toHaveBeenCalled();
  });
});

describe("readXlsxSummary", () => {
  it("逐表给结构和前若干格，用完关会话", async () => {
    const session = { id: "xs-1", sheets: SHEETS };
    sessionApi.openSessionForPath.mockResolvedValue(session);
    const merges = Array.from({ length: READ_SUMMARY_MAX_MERGES + 2 }, (_, i) => ({ ref: `A${i + 1}:B${i + 1}` }));
    sessionApi.sheetLayout.mockImplementation((_s, sheetId) =>
      sheetId === "s1"
        ? { rowCount: 50000, colCount: 2, merges, freeze: { rows: 1, cols: 0, topRow: 1, leftCol: 0 } }
        : { rowCount: 0, colCount: 0, merges: [], freeze: null },
    );
    sessionApi.readRange.mockImplementation(fakeRows([{ r: 0, cells: [cell(0, "Total")] }]));

    const out = await readXlsxSummary({ path: "C:/w/big.xlsx", tmpDir: "C:/tmp" });

    expect(sessionApi.openSessionForPath).toHaveBeenCalledWith("C:/w/big.xlsx", { tmpDir: "C:/tmp" });
    expect(sessionApi.ensureSheetSource).toHaveBeenCalledTimes(SHEETS.length);
    expect(out.maxCells).toBe(READ_SUMMARY_MAX_CELLS);
    expect(out.sheets[0]).toMatchObject({
      sheetId: "s1",
      name: "Data",
      visibility: "visible",
      rowCount: 50000,
      colCount: 2,
      freezeRows: 1,
      freezeCols: 0,
      mergeCount: READ_SUMMARY_MAX_MERGES + 2,
      cells: [{ ref: "A1", value: "Total", formula: null }],
      truncated: false,
    });
    expect(out.sheets[0].merges).toHaveLength(READ_SUMMARY_MAX_MERGES);
    expect(out.sheets[1]).toMatchObject({ name: "汇总", visibility: "hidden", freezeRows: 0, cells: [] });
    expect(sessionApi.closeSession).toHaveBeenCalledWith(session);
  });

  it("读表出错也关会话", async () => {
    const session = { id: "xs-2", sheets: SHEETS };
    sessionApi.openSessionForPath.mockResolvedValue(session);
    sessionApi.ensureSheetSource.mockRejectedValueOnce(new Error("disk full"));
    await expect(readXlsxSummary({ path: "a.xlsx", tmpDir: "t" })).rejects.toThrow("disk full");
    expect(sessionApi.closeSession).toHaveBeenCalledWith(session);
  });
});
