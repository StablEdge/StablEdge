import { describe, expect, it } from "vitest";
import { EMPTY_DRAFT_LOG, draftOps, recordDo, recordUndo } from "./draftLog";
import { rangeValuesOp, type XlsxEditOp } from "./editOps";
import { newStep } from "./undoStack";

const set = (value: string) => rangeValuesOp("1", { r0: 0, c0: 0, r1: 0, c1: 0 }, [[value]]);
const restore: XlsxEditOp = { kind: "xlsx_session_restore", snapshot: 1 };

describe("draftLog", () => {
  it("撤销刚做的一步直接弹掉，重做记原始 op", () => {
    const step = newStep(1, [set("new")], [set("old")]);
    const done = recordDo(EMPTY_DRAFT_LOG, step);
    expect(draftOps(done)).toEqual([set("new")]);
    const undone = recordUndo(done, step);
    expect(undone).toEqual([]);
    expect(draftOps(recordDo(undone!, { ...step, forward: [restore] }))).toEqual([set("new")]);
  });

  it("保存后再撤销：记反向 op；再重做抵掉那条记录", () => {
    const step = newStep(1, [set("new")], [set("old")]);
    const undone = recordUndo(EMPTY_DRAFT_LOG, step)!;
    expect(draftOps(undone)).toEqual([set("old")]);
    expect(recordDo(undone, step)).toEqual([]);
  });

  it("保存后反向 op 带快照回滚的步记不了", () => {
    expect(
      recordUndo(EMPTY_DRAFT_LOG, newStep(1, [{ kind: "xlsx_add_sheet", name: "表" }], [restore])),
    ).toBeNull();
  });
});
