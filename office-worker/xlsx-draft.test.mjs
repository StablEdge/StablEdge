import { describe, expect, it } from "vitest";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { overlayCellOf, overlayExtentOf, overlayRowsOf } from "./xlsx-draft-adapter.mjs";
import { TEST_VIEW, blockOfRef, memorySession, patchMap, rangeOp } from "./xlsx-draft.test-helper.mjs";
import { editSession } from "./xlsx-session-edit.mjs";
import { columnLabel } from "./xlsx-xml.mjs";

const SHEETS = {
  数据: {
    A1: { v: "10", t: "n", s: 1 },
    A2: { v: "20", t: "n" },
    A3: { v: "30", t: "n" },
    A4: { v: "60", t: "n", f: "SUM(A1:A3)" },
    B1: { v: "20", t: "n", f: "A1*2" },
    C1: { v: "21", t: "n", f: "B1+1" },
    D1: { v: "001", t: "s" },
    E1: { v: "TRUE", t: "b" },
  },
  汇总: { A1: { v: "60", t: "n", f: "数据!A4" } },
};

const ALL_CACHED = [blockOfRef("1", "A1"), blockOfRef("2", "A1")];

function setup() {
  const { session, draft } = memorySession(SHEETS);
  const edit = (ops, cached = ALL_CACHED) =>
    editSession(session, draft, TEST_VIEW, { sessionId: "s1", baseRev: session.rev, ops, cachedBlocks: cached });
  return { session, draft, edit };
}

describe("xlsx.session.edit：改格与依赖重算", () => {
  it("改 A1 后同表、跨表、间接依赖都当场重算并随补丁返回，样式保留", () => {
    const { edit, session } = setup();
    const out = edit([rangeOp("1", "A1", [["100"]])]);
    expect(out.rev).toBe(1);
    expect(session.rev).toBe(1);
    const data = patchMap(out.patches, "1", columnLabel);
    expect(data.get("A1")).toMatchObject({ v: "100", t: "n", s: 1 });
    expect(data.get("B1")).toMatchObject({ v: "200", f: "A1*2" });
    expect(data.get("C1")).toMatchObject({ v: "201" });
    expect(data.get("A4")).toMatchObject({ v: "150" });
    expect(patchMap(out.patches, "2", columnLabel).get("A1")).toMatchObject({ v: "150" });
    expect(out.partial).toBe(false);
  });

  it("反向 op 发回去就撤销；改回和文件一样时草稿里不留这一格", () => {
    const { edit, draft } = setup();
    const out = edit([rangeOp("数据", "A1:A2", [["1"], ["2"]])]);
    expect(out.inverse).toEqual([rangeOp("1", "A1:A2", [["10"], ["20"]])]);
    const undo = edit(out.inverse);
    expect(patchMap(undo.patches, "1", columnLabel).get("A4")).toMatchObject({ v: "60" });
    expect(draft.editCount).toBe(0);
  });

  it("一批多个 op 的反向 op 已倒序，同一格改两次能撤回原值", () => {
    const { edit } = setup();
    const out = edit([rangeOp("1", "A1", [["5"]]), rangeOp("1", "A1", [["6"]])]);
    expect(out.inverse.map((op) => op.values[0][0])).toEqual(["5", "10"]);
    const undo = edit(out.inverse);
    expect(patchMap(undo.patches, "1", columnLabel).get("A1")).toMatchObject({ v: "10" });
  });

  it("文本、布尔原样还原：'001 仍是文本，TRUE 仍是布尔", () => {
    const { edit } = setup();
    const out = edit([rangeOp("1", "D1:E1", [["7", "x"]])]);
    expect(out.inverse[0].values).toEqual([["'001", "TRUE"]]);
    const undo = edit(out.inverse);
    const cells = patchMap(undo.patches, "1", columnLabel);
    expect(cells.get("D1")).toMatchObject({ v: "001", t: "s" });
    expect(cells.get("E1")).toMatchObject({ v: "TRUE", t: "b" });
  });

  it("1×1 填满整个区间；新写的公式按大写求值", () => {
    const { edit } = setup();
    const out = edit([rangeOp("1", "A1:A3", [["1"]]), rangeOp("1", "F1", [["=sum(a1:a3)"]])]);
    const cells = patchMap(out.patches, "1", columnLabel);
    expect(cells.get("A4")).toMatchObject({ v: "3" });
    expect(cells.get("F1")).toMatchObject({ v: "3", f: "SUM(A1:A3)" });
  });

  it("不在前端缓存里的格子只回失效块，读到时再算", () => {
    const { edit, draft } = setup();
    const out = edit([rangeOp("1", "A1", [["1"]])], [blockOfRef("1", "A1")]);
    expect(out.invalidBlocks).toEqual([blockOfRef("2", "A1")]);
    expect(draft.cell("2", 1, 0)).toMatchObject({ v: "51" });
  });

  it("文件里没有的格子写进草稿后出现在 extraRows 里", () => {
    const { edit, draft } = setup();
    edit([rangeOp("1", "Z500", [["备注"]])]);
    expect(draft.extraRows("1", 401, 600, 0, 63)).toEqual([{ r: 500, cells: [{ c: 25, s: 0, v: "备注", t: "s" }] }]);
  });

  it("清空没有样式的格子回 deleted；有样式的只清值保留样式", () => {
    const { edit } = setup();
    const cells = patchMap(edit([rangeOp("1", "A1:A2", [[""]])]).patches, "1", columnLabel);
    expect(cells.get("A1")).toMatchObject({ r: 0, c: 0, s: 1, t: "", v: "" });
    expect(cells.get("A1").deleted).toBeUndefined();
    expect(cells.get("A2")).toMatchObject({ r: 1, c: 0, deleted: true });
    expect(cells.get("A4")).toMatchObject({ v: "30" });
  });

  it("挂点按 0 基行列返回 BaseCell 形状的原值", () => {
    const { edit, draft } = setup();
    expect(overlayCellOf(draft, "1", 0, 0)).toBeUndefined();
    edit([rangeOp("1", "A1", [["5"]]), rangeOp("1", "B3", [["x"]])]);
    expect(overlayCellOf(draft, "1", 0, 0)).toEqual({ v: "5", t: "n", f: null, s: 1 });
    expect(overlayCellOf(draft, "1", 0, 1)).toEqual({ v: "10", t: "n", f: "A1*2", s: 0 });
    expect(overlayCellOf(draft, "1", 5, 5)).toBeUndefined();
    expect(overlayRowsOf(draft, "1", 0, 199, 0, 63)).toEqual([
      { r: 2, cells: [{ c: 1, v: "x", t: "s", f: null, s: 0 }] },
    ]);
    expect(overlayCellOf(null, "1", 0, 0)).toBeUndefined();
  });

  it("overlayExtent 返回草稿格的最后行列下标（0 基），改回原值后不再算", () => {
    const { edit, draft } = setup();
    expect(overlayExtentOf(null, "1")).toBeNull();
    expect(overlayExtentOf(draft, "1")).toBeNull();
    const out = edit([rangeOp("1", "Z500", [["备注"]]), rangeOp("1", "B3", [["x"]])]);
    expect(overlayExtentOf(draft, "1")).toEqual({ maxRow: 499, maxCol: 25 });
    expect(overlayExtentOf(draft, "2")).toBeNull();
    edit(out.inverse);
    expect(overlayExtentOf(draft, "1")).toBeNull();
  });

  it("循环引用能结束，不抛错", () => {
    const { edit } = setup();
    const out = edit([rangeOp("1", "G1:H1", [["=H1+1", "=G1+1"]])]);
    expect(patchMap(out.patches, "1", columnLabel).has("G1")).toBe(true);
  });
});

describe("xlsx.session.edit：校验", () => {
  it("一批里任何一个 op 不合法就整批不动", () => {
    const { edit, draft, session } = setup();
    const error = (() => {
      try {
        edit([rangeOp("1", "A1", [["1"]]), rangeOp("1", "A1:B2", [["1", "2"]])]);
      } catch (e) {
        return e;
      }
      return null;
    })();
    expect(error).toBeInstanceOf(OfficeWorkerError);
    expect(error.code).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    expect(error.message).toContain("ops[1]");
    expect(draft.editCount).toBe(0);
    expect(session.rev).toBe(0);
  });

  it("baseRev 对不上、工作表不存在、结构 op 都拒绝", () => {
    const { session, draft } = memorySession(SHEETS);
    const run = (params) => {
      try {
        editSession(session, draft, TEST_VIEW, params);
      } catch (e) {
        return e.code;
      }
      return null;
    };
    expect(run({ baseRev: 3, ops: [] })).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    expect(run({ baseRev: 0, ops: [rangeOp("9", "A1", [["1"]])] })).toBe(OFFICE_WORKER_ERROR.SHEET_NOT_FOUND);
    expect(run({ baseRev: 0, ops: [{ kind: "xlsx_add_sheet", name: "新表" }] })).toBe(
      OFFICE_WORKER_ERROR.OP_UNSUPPORTED,
    );
  });

  it("空 ops 是轮询：rev 不变，没有反向 op", () => {
    const { edit } = setup();
    expect(edit([])).toEqual({
      rev: 0,
      inverse: [],
      patches: [],
      invalidBlocks: [],
      layoutChanged: [],
      sheetsChanged: false,
      partial: false,
      newStyles: null,
    });
  });
});
