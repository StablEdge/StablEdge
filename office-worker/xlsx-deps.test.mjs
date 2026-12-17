import { describe, expect, it } from "vitest";
import { DependencyIndex, cellKey, keyCol, keyRow } from "./xlsx-deps.mjs";
import { MAX_SHEET_COL, MAX_SHEET_ROW, formulaRefs } from "./xlsx-formula-refs.mjs";

describe("formulaRefs", () => {
  it("单元格、区间、整列、整行、带表名前缀都认，字符串里的不算", () => {
    const { refs, volatile } = formulaRefs(`=SUM(A1:A3)+数据!$B$2+'my ''x'''!C1:D2+COUNTA(G:G)+SUM(2:3)&"Z9"`);
    expect(refs).toEqual([
      { sheet: null, minRow: 1, maxRow: 3, minCol: 0, maxCol: 0 },
      { sheet: "数据", minRow: 2, maxRow: 2, minCol: 1, maxCol: 1 },
      { sheet: "my 'x'", minRow: 1, maxRow: 2, minCol: 2, maxCol: 3 },
      { sheet: null, minRow: 1, maxRow: MAX_SHEET_ROW, minCol: 6, maxCol: 6 },
      { sheet: null, minRow: 2, maxRow: 3, minCol: 0, maxCol: MAX_SHEET_COL },
    ]);
    expect(volatile).toBe(false);
  });

  it("函数名里的数字不当引用，错误值和布尔不当名称", () => {
    expect(formulaRefs("LOG10(A1)+IF(TRUE,#N/A,1)")).toEqual({
      refs: [{ sheet: null, minRow: 1, maxRow: 1, minCol: 0, maxCol: 0 }],
      volatile: false,
    });
  });

  it.each(["TODAY()+A1", "INDIRECT(\"A\"&B1)", "税率*A1", "Table1[金额]"])("%s 按易变处理", (formula) => {
    expect(formulaRefs(formula).volatile).toBe(true);
  });
});

function ids(order) {
  return order.map(({ sheet, key }) => `${sheet}!${keyRow(key)}:${keyCol(key)}`);
}

describe("DependencyIndex", () => {
  it("间接依赖按广度优先返回，跨表依赖也找得到", () => {
    const deps = new DependencyIndex();
    deps.setFormula("数据", 1, 1, "A1*2");
    deps.setFormula("数据", 1, 2, "B1+1");
    deps.setFormula("汇总", 1, 0, "数据!C1");
    const order = deps.collectDirty(new Map([["数据", [cellKey(1, 0)]]]));
    expect(ids(order)).toEqual(["数据!1:1", "数据!1:2", "汇总!1:0"]);
  });

  it("替换、删除公式后不再命中；表名不分大小写", () => {
    const deps = new DependencyIndex();
    deps.setFormula("Sheet1", 1, 1, "A1");
    deps.setFormula("Sheet1", 1, 1, "C5");
    expect(deps.collectDirty(new Map([["SHEET1", [cellKey(1, 0)]]]))).toEqual([]);
    expect(ids(deps.collectDirty(new Map([["sheet1", [cellKey(5, 2)]]])))).toEqual(["sheet1!1:1"]);
    deps.setFormula("Sheet1", 1, 1, null);
    expect(deps.size).toBe(0);
    expect(deps.collectDirty(new Map([["sheet1", [cellKey(5, 2)]]]))).toEqual([]);
  });

  it("宽区间（整行）和普通区间都按行号二分命中", () => {
    const deps = new DependencyIndex();
    deps.setFormula("s", 1, 0, "SUM(3:4)");
    deps.setFormula("s", 1, 1, "SUM(C10:C20)");
    expect(ids(deps.collectDirty(new Map([["s", [cellKey(4, 9000)]]])))).toEqual(["s!1:0"]);
    expect(ids(deps.collectDirty(new Map([["s", [cellKey(9, 2), cellKey(21, 2)]]])))).toEqual([]);
    expect(ids(deps.collectDirty(new Map([["s", [cellKey(9, 2), cellKey(15, 2)]]])))).toEqual(["s!1:1"]);
  });

  it("带环能结束；易变公式每次都算脏，并且波及引用它的公式", () => {
    const deps = new DependencyIndex();
    deps.setFormula("s", 1, 0, "B1+1");
    deps.setFormula("s", 1, 1, "A1+1");
    expect(ids(deps.collectDirty(new Map([["s", [cellKey(1, 0)]]])))).toEqual(["s!1:1", "s!1:0"]);
    deps.setFormula("s", 5, 0, "NOW()");
    deps.setFormula("s", 5, 1, "A5+1");
    expect(ids(deps.collectDirty(new Map([["s", [cellKey(99, 9)]]])))).toEqual(["s!5:0", "s!5:1"]);
  });
});
