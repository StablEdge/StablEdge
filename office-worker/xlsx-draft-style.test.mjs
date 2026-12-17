import { describe, expect, it } from "vitest";

import { applyDraftOps, draftOpsChangeStyles } from "./xlsx-draft-ops.mjs";
import { memorySession } from "./xlsx-draft.test-helper.mjs";
import { cellKey } from "./xlsx-deps.mjs";
import { INPUT_KIND } from "./xlsx-range-input.mjs";
import { rewriteSheetRows } from "./xlsx-save-rows.mjs";

// 填充带源格样式（0.4.5.x）：草稿认 plan.styleAt，会改到样式的批次由会话转走快照撤销，写 XML 时带上 style。
const fill = (extra = {}) => ({ kind: "xlsx_fill_range", sheet_id: "1", source: "A1", target: "A1:A3", ...extra });

function sheetWithStyledSource() {
  return memorySession({ S: { A1: { v: "5", t: "n", s: 3 }, A3: { v: "", t: "", s: 1 } } });
}

describe("填充带源格样式", () => {
  it("draftOpsChangeStyles：源格样式和目标不同为 true；只填值、普通改值为 false", () => {
    const { draft } = sheetWithStyledSource();
    expect(draftOpsChangeStyles(draft, [fill()])).toBe(true);
    expect(draftOpsChangeStyles(draft, [fill({ content: "values_only" })])).toBe(false);
    expect(draftOpsChangeStyles(draft, [{ kind: "xlsx_set_range_values", sheet_id: "1", range: "B1", values: [["x"]] }])).toBe(
      false,
    );
    // 规划失败不在这里报（留给 applyDraftOps 带下标报）
    expect(draftOpsChangeStyles(draft, [{ kind: "xlsx_fill_range", sheet_id: "1" }])).toBe(false);
  });

  it("applyDraftOps 把源格样式号写到目标格，styleAt / cell / inputForWrite 都看得到", () => {
    const { draft } = sheetWithStyledSource();
    applyDraftOps(draft, [fill()]);
    expect(draft.styleAt("1", 2, 0)).toBe(3);
    expect(draft.styleAt("1", 3, 0)).toBe(3);
    expect(draft.cell("1", 2, 0).s).toBe(3);
    const edit = draft.editAt("1", cellKey(3, 0));
    expect(draft.inputForWrite("1", cellKey(3, 0), edit)).toMatchObject({ style: 3 });
  });

  it("之后不带样式的改值保留已改的样式；值和样式都改回文件原样时草稿去掉", () => {
    const { draft } = sheetWithStyledSource();
    applyDraftOps(draft, [fill()]);
    applyDraftOps(draft, [{ kind: "xlsx_set_range_values", sheet_id: "1", range: "A2", values: [["9"]] }]);
    expect(draft.styleAt("1", 2, 0)).toBe(3);
    draft.setInput("1", 2, 0, { kind: INPUT_KIND.EMPTY }, 0);
    expect(draft.editAt("1", cellKey(2, 0))).toBeUndefined();
  });

  it("样式没变时 inputForWrite 给原输入（不多写 s）", () => {
    const { draft } = memorySession({ S: { A1: { v: "1", t: "n", s: 2 } } });
    applyDraftOps(draft, [{ kind: "xlsx_set_range_values", sheet_id: "1", range: "A1", values: [["7"]] }]);
    const edit = draft.editAt("1", cellKey(1, 0));
    expect(draft.inputForWrite("1", cellKey(1, 0), edit)).toBe(edit.input);
  });
});

describe("rewriteSheetRows 认输入的 style", () => {
  it("带 style 的输入换掉原格的 s，不带的保留原 s", () => {
    const xml =
      '<worksheet><sheetData><row r="1"><c r="A1" s="2"><v>1</v></c><c r="B1" s="4"><v>2</v></c></row></sheetData></worksheet>';
    const edits = new Map([
      [
        1,
        new Map([
          [0, { kind: INPUT_KIND.NUMBER, text: "7", style: 5 }],
          [1, { kind: INPUT_KIND.NUMBER, text: "8" }],
        ]),
      ],
    ]);
    const result = rewriteSheetRows(xml, { edits });
    expect(result.xml).toContain('<c r="A1" s="5"><v>7</v></c>');
    expect(result.xml).toContain('<c r="B1" s="4"><v>8</v></c>');
  });
});
