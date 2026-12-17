import { describe, expect, it } from "vitest";
import { TIMELINE_FOLD_CHARS, TIMELINE_PAGE } from "./timelineConstants";
import {
  entryTone,
  isFoldable,
  isOwnEntry,
  isProcessEntry,
  shownCount,
  timelineEntries,
} from "./timelineLogic";

const e = (actor: string, kind: string, text = "") => ({ actor, kind, text });

describe("时间线纯逻辑（待办历史 F2）", () => {
  it("过程记录：补充、备注、外部同步，以及 Agent 写的进展；同事状态不算", () => {
    expect(isProcessEntry(e("self", "supplement"))).toBe(true);
    expect(isProcessEntry(e("external:x", "external_comment"))).toBe(true);
    expect(isProcessEntry(e("agent:t", "status", "开始执行"))).toBe(true);
    expect(isProcessEntry(e("colleague:u", "status", "accepted"))).toBe(false);
    expect(isProcessEntry(e("self", "created"))).toBe(false);
  });

  it("节点颜色：通过/完成绿，拒绝/打回/失败橙，取消结束灰，其余蓝", () => {
    expect(entryTone(e("colleague:u", "review_accepted"))).toBe("success");
    expect(entryTone(e("self", "ended", "merged\n备注"))).toBe("success");
    expect(entryTone(e("self", "ended", "cancelled"))).toBe("neutral");
    expect(entryTone(e("colleague:u", "status", "declined：本周排满了"))).toBe("warning");
    expect(entryTone(e("colleague:u", "status", "approved"))).toBe("success");
    expect(entryTone(e("self", "dispatch_failed"))).toBe("warning");
    expect(entryTone(e("self", "dispatched"))).toBe("info");
    expect(entryTone(e("self", "note"))).toBe("neutral");
  });

  it("自己和宿主记的实心，同事、Agent、外部平台空心", () => {
    expect([isOwnEntry(e("self", "x")), isOwnEntry(e("host", "x"))]).toEqual([true, true]);
    expect([isOwnEntry(e("colleague:u", "x")), isOwnEntry(e("agent:t", "x"))]).toEqual([
      false,
      false,
    ]);
  });

  it("只看状态去掉过程记录，全部原样", () => {
    const all = [e("self", "created"), e("self", "note"), e("agent:t", "status")];
    expect(timelineEntries(all, "all")).toBe(all);
    expect(timelineEntries(all, "status")).toEqual([all[0]]);
  });

  it("先画一页；定位的那条在后面时画到它为止；找不到照常", () => {
    const rows = Array.from({ length: TIMELINE_PAGE * 2 }, (_, i) => ({ id: `h${i}` }));
    expect(shownCount(rows, 1, null)).toBe(TIMELINE_PAGE);
    expect(shownCount(rows, 2, null)).toBe(TIMELINE_PAGE * 2);
    expect(shownCount(rows, 1, `h${TIMELINE_PAGE + 4}`)).toBe(TIMELINE_PAGE + 5);
    expect(shownCount(rows, 1, "nope")).toBe(TIMELINE_PAGE);
  });

  it("超长或带换行的正文才折叠", () => {
    expect(isFoldable("短")).toBe(false);
    expect(isFoldable("a".repeat(TIMELINE_FOLD_CHARS + 1))).toBe(true);
    expect(isFoldable("第一行\n第二行")).toBe(true);
  });
});
