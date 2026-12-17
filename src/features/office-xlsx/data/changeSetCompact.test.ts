import { describe, expect, it } from "vitest";
import { buildChangeSet, compactOps } from "./changeSetCompact";
import { parseRange, rangeText, rangeValuesOp, type XlsxOfficeOp } from "./editOps";

const put = (sheet: string, range: string, value: string): XlsxOfficeOp =>
  rangeValuesOp(sheet, parseRange(range)!, [[value]]);

describe("compactOps", () => {
  it("同一格改多次只留最后一次；被整片盖住的也丢掉", () => {
    const ops = [
      put("1", "A1", "a"),
      { kind: "xlsx_set_cell_value", sheet_id: "1", cell: "B2", value: "b" } as XlsxOfficeOp,
      put("1", "A1", "c"),
      put("1", "A1:C3", ""),
    ];
    expect(compactOps(ops)).toEqual([put("1", "A1:C3", "")]);
  });

  it("部分重叠和别的表都保留，并保持原顺序", () => {
    const ops = [put("1", "A1:B2", "x"), put("2", "A1", "y"), put("1", "B2:C3", "z")];
    expect(compactOps(ops)).toEqual(ops);
  });

  it("结构类 op 是屏障，前后的改值不合并", () => {
    const ops = [
      put("1", "A1", "a"),
      { kind: "xlsx_add_sheet", name: "新" } as XlsxOfficeOp,
      put("1", "A1", "b"),
    ];
    expect(compactOps(ops)).toEqual(ops);
  });

  it("地址不合法的 op 原样留给 worker 报错", () => {
    const bad = {
      kind: "xlsx_set_cell_value",
      sheet_id: "1",
      cell: "1A",
      value: "x",
    } as XlsxOfficeOp;
    expect(compactOps([bad, put("1", "A1", "a")])).toEqual([bad, put("1", "A1", "a")]);
    expect(buildChangeSet([bad]).doc_kind).toBe("xlsx");
  });
});

describe("parseRange / rangeText", () => {
  it("任意对角归一化，单格不带冒号", () => {
    expect(parseRange("C3:A1")).toEqual({ r0: 0, c0: 0, r1: 2, c1: 2 });
    expect(rangeText({ r0: 4, c0: 1, r1: 4, c1: 1 })).toBe("B5");
    expect(parseRange("A1:B2:C3")).toBeNull();
  });
});
