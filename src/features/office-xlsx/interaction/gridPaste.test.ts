import { describe, expect, it, vi } from "vitest";

import type { XlsxGridApi } from "../ui/gridTypes";
import { cutPaste, valuesPaste } from "./gridPaste";

function fakeApi(
  range = { r0: 1, c0: 1, r1: 1, c1: 1 },
  object: { objectId: string } | null = null,
) {
  return {
    sheetId: "1",
    selection: () => ({ ranges: [range], activeRange: 0, object }),
  } as unknown as XlsxGridApi;
}

describe("gridPaste", () => {
  it("剪切搬动优先：onPasteCut 返回数组就照它发，返回 null 照普通粘贴", () => {
    const move = { kind: "xlsx_move_range" } as never;
    const onPasteCut = vi.fn().mockReturnValueOnce([move]).mockReturnValueOnce(null);
    expect(cutPaste(fakeApi(), onPasteCut)).toEqual({ kind: "ops", ops: [move], select: null });
    expect(onPasteCut).toHaveBeenCalledWith({ sheetId: "1", row: 1, col: 1 });
    expect(cutPaste(fakeApi(), onPasteCut)).toBeNull();
    expect(cutPaste(fakeApi(), undefined)).toBeNull();
  });

  it("贴值：从选区左上角按内容大小写一个 set_range_values，并选中粘贴区", () => {
    const paste = valuesPaste(fakeApi(), { html: null, text: "a\tb\nc\td" }, false);
    expect(paste).toEqual({
      kind: "ops",
      ops: [
        {
          kind: "xlsx_set_range_values",
          sheet_id: "1",
          range: "B2:C3",
          values: [
            ["a", "b"],
            ["c", "d"],
          ],
        },
      ],
      select: { r0: 1, c0: 1, r1: 2, c1: 2 },
    });
  });

  it("只粘贴值不看 HTML；选中对象、剪贴板空时什么都不做；越界报错", () => {
    const html = "<table><tr><td>x</td></tr></table>";
    const onlyText = valuesPaste(fakeApi(), { html, text: "t" }, true);
    expect(onlyText.kind === "ops" && onlyText.ops[0]).toMatchObject({ values: [["t"]] });
    expect(
      valuesPaste(fakeApi(undefined, { objectId: "o" }), { html: null, text: "t" }, false),
    ).toEqual({ kind: "none" });
    expect(valuesPaste(fakeApi(), { html: null, text: null }, false)).toEqual({ kind: "none" });
    const edge = fakeApi({ r0: 1_048_575, c0: 0, r1: 1_048_575, c1: 0 });
    expect(valuesPaste(edge, { html: null, text: "a\nb" }, false)).toEqual({
      kind: "error",
      reason: "outOfBounds",
    });
  });
});
