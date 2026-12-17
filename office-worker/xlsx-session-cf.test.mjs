import { describe, expect, it, vi } from "vitest";

import { splitCellRef } from "./xlsx-xml.mjs";

// 会话层只用 sheetData / sheetSource / sheetRowIndex 和 overlayCell 挂点，这里换成内存假会话：
// session.grid[sheetId] 是二维文本表（0 基），session.tail[sheetId] 是 `<sheetData>` 之后那段 XML，
// session.over 是草稿覆盖（"r:c" → BaseCell | null）。
vi.mock("./xlsx-session-sheet.mjs", () => ({
  sheetData: (session, sheetId) => {
    const grid = session.grid[sheetId];
    if (!grid) throw new Error(`sheet ${sheetId} not ready`);
    const baseCell = (r, c) => {
      const v = grid[r]?.[c];
      return v === undefined || v === "" ? null : { v, t: "n", s: 0, f: null };
    };
    return {
      maxRow: grid.length - 1,
      maxCol: Math.max(-1, ...grid.map((row) => row.length - 1)),
      baseCell,
      // 假表里没有无缓存值的公式，现算后的格子和文件原样相同。
      computedCell: baseCell,
      values: {
        get(ref) {
          const pos = splitCellRef(ref);
          if (!pos) return "";
          const over = session.over.get(`${pos.row - 1}:${pos.col}`);
          return (over === undefined ? baseCell(pos.row - 1, pos.col) : over)?.v ?? "";
        },
      },
    };
  },
}));
vi.mock("./xlsx-session-source.mjs", () => ({
  sheetSource: (session, sheetId) => Buffer.from(session.tail[sheetId] ?? "", "utf8"),
}));
vi.mock("./xlsx-session-rows.mjs", () => ({ sheetRowIndex: () => ({ dataEnd: 0 }) }));
vi.mock("./xlsx-session-hooks.mjs", () => ({
  sessionHooks: { overlayCell: (session, _sheetId, r, c) => session.over.get(`${r}:${c}`) },
}));

const { cfHitsForBlock, dropCfCache, withCfRefresh } = await import("./xlsx-session-cf.mjs");

const ALL = { r0: 0, r1: 199, c0: 0, c1: 63 };
const cf = (sqref, rules) => `<conditionalFormatting sqref="${sqref}">${rules}</conditionalFormatting>`;

function fakeSession(grid, tail, extra = {}) {
  return {
    rev: 0,
    sheets: [
      { sheetId: "1", name: "数据" },
      { sheetId: "2", name: "参数" },
    ],
    derived: {},
    grid: { 1: grid, ...extra.grids },
    tail: { 1: tail },
    over: new Map(),
  };
}
const editResult = (over = {}) => ({ rev: 1, inverse: [], patches: [], invalidBlocks: [], layoutChanged: [], sheetsChanged: false, partial: false, newStyles: null, ...over });

describe("cfHitsForBlock", () => {
  it("没有规则的表给空数组", () => {
    expect(cfHitsForBlock(fakeSession([["1"]], ""), "1", ALL)).toEqual([]);
  });

  it("cellIs 和 expression 走公式引擎，按相对引用逐格平移", () => {
    const tail =
      cf("A1:A3", '<cfRule type="cellIs" dxfId="0" priority="1" operator="greaterThan"><formula>$B$1</formula></cfRule>') +
      cf("C1:C3", '<cfRule type="expression" dxfId="1" priority="2"><formula>$A1&gt;参数!$A$1</formula></cfRule>');
    const session = fakeSession(
      [
        ["3", "5", ""],
        ["7", "", ""],
        ["6", "", ""],
      ],
      tail,
      { grids: { 2: [["6"]] } },
    );
    expect(cfHitsForBlock(session, "1", ALL)).toEqual([
      { r: 1, c: 0, dxf: 0 },
      { r: 1, c: 2, dxf: 1 },
      { r: 2, c: 0, dxf: 0 },
    ]);
  });

  it("同一格：dxf 取 priority 最前的命中，色阶和数据条叠加；stopIfTrue 后不看后面的规则", () => {
    const tail =
      cf("A1:A3", '<cfRule type="cellIs" dxfId="5" priority="3" operator="greaterThan"><formula>0</formula></cfRule>') +
      cf("A1:A3", '<cfRule type="cellIs" dxfId="2" priority="1" operator="greaterThan"><formula>1</formula></cfRule>') +
      cf("A1:A3", '<cfRule type="dataBar" priority="2"><dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="FF638EC6"/></dataBar></cfRule>') +
      cf("A3", '<cfRule type="cellIs" dxfId="9" priority="0" operator="equal" stopIfTrue="1"><formula>3</formula></cfRule>');
    const hits = cfHitsForBlock(fakeSession([["1"], ["2"], ["3"]], tail), "1", ALL);
    expect(hits).toEqual([
      { r: 0, c: 0, bar: { ratio: 0.1, color: "#638EC6" }, dxf: 5 },
      { r: 1, c: 0, dxf: 2, bar: { ratio: 0.5, color: "#638EC6" } },
      { r: 2, c: 0, dxf: 9 },
    ]);
  });

  it("只给块内的格，整列规则只算到数据末行", () => {
    const tail = cf("A1:A1048576", '<cfRule type="containsBlanks" dxfId="0" priority="1"/>');
    const session = fakeSession([["x"], [""], ["y"], [""]], tail);
    expect(cfHitsForBlock(session, "1", ALL)).toEqual([
      { r: 1, c: 0, dxf: 0 },
      { r: 3, c: 0, dxf: 0 },
    ]);
    expect(cfHitsForBlock(session, "1", { r0: 2, r1: 3, c0: 0, c1: 63 })).toEqual([{ r: 3, c: 0, dxf: 0 }]);
    expect(cfHitsForBlock(session, "1", { r0: 0, r1: 199, c0: 64, c1: 127 })).toEqual([]);
  });

  it("整片统计每个 rev 算一次：同 rev 读缓存，rev 变了按新值重算（含草稿值）", () => {
    const tail = cf("A1:A3", '<cfRule type="top10" dxfId="0" priority="1" rank="1"/>');
    const session = fakeSession([["1"], ["2"], ["3"]], tail);
    expect(cfHitsForBlock(session, "1", ALL)).toEqual([{ r: 2, c: 0, dxf: 0 }]);
    session.over.set("0:0", { v: "9", t: "n", s: 0, f: null });
    // 同一 rev：阈值还是旧的 3，新值 9 ≥ 3 也命中
    expect(cfHitsForBlock(session, "1", ALL)).toEqual([
      { r: 0, c: 0, dxf: 0 },
      { r: 2, c: 0, dxf: 0 },
    ]);
    session.rev = 1;
    expect(cfHitsForBlock(session, "1", ALL)).toEqual([{ r: 0, c: 0, dxf: 0 }]);
  });

  it("dropCfCache 后即使 rev 没变也重算（轮询补算、换底稿）", () => {
    const tail = cf("A1:A2", '<cfRule type="top10" dxfId="0" priority="1" rank="1"/>');
    const session = fakeSession([["1"], ["2"]], tail);
    expect(cfHitsForBlock(session, "1", ALL)).toEqual([{ r: 1, c: 0, dxf: 0 }]);
    session.over.set("0:0", { v: "5", t: "n", s: 0, f: null });
    dropCfCache(session);
    expect(cfHitsForBlock(session, "1", ALL)).toEqual([{ r: 0, c: 0, dxf: 0 }]);
  });

  it("读不了表时不让读块失败", () => {
    const session = fakeSession([["1"]], "");
    session.tail[9] = cf("A1", '<cfRule type="top10" dxfId="0" priority="1"/>');
    expect(cfHitsForBlock(session, "9", ALL)).toEqual([]);
  });
});

describe("withCfRefresh", () => {
  const tail = cf("A1:A300", '<cfRule type="top10" dxfId="0" priority="1" rank="1"/>');
  const key = (br, bc, sheetId = "1") => ({ sheetId, br, bc });

  it("回包没有变化（空轮询）原样返回，不丢缓存", () => {
    const session = fakeSession([["1"]], tail);
    cfHitsForBlock(session, "1", ALL);
    const cache = session.derived.cf;
    const result = editResult();
    expect(withCfRefresh(session, result, [key(0, 0)])).toBe(result);
    expect(session.derived.cf).toBe(cache);
  });

  it("有变化：丢缓存，和规则区域相交的已缓存块并进 invalidBlocks，不重复、不列 layoutChanged 的表", () => {
    const session = fakeSession([["1"]], tail);
    cfHitsForBlock(session, "1", ALL);
    const cache = session.derived.cf;
    const result = editResult({
      patches: [{ sheetId: "1", r: 0, c: 0, s: 0, t: "n", v: "2" }],
      invalidBlocks: [key(1, 0)],
      layoutChanged: ["2"],
    });
    const out = withCfRefresh(session, result, [key(0, 0), key(1, 0), key(2, 0), key(0, 1), key(0, 0, "2")]);
    expect(out.invalidBlocks).toEqual([key(1, 0), key(0, 0)]);
    expect(out.patches).toBe(result.patches);
    expect(session.derived.cf).not.toBe(cache);
  });

  it("没传已缓存块时只丢缓存", () => {
    const session = fakeSession([["1"]], tail);
    cfHitsForBlock(session, "1", ALL);
    const result = editResult({ patches: [{ sheetId: "1", r: 0, c: 0, s: 0, t: "n", v: "2" }] });
    expect(withCfRefresh(session, result, undefined)).toBe(result);
    expect(session.derived.cf).toBeNull();
  });
});
