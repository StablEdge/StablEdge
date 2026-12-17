import { describe, expect, it, vi } from "vitest";

import type {
  XlsxCellStyle,
  XlsxEditResult,
  XlsxSessionOpenResult,
} from "../../../generated/commands";
import { appendNewStyles, applyEditResult } from "./editResultEffects";

vi.mock("../../../platform/log", () => ({ logger: { warn: vi.fn() } }));

const style = (bold: boolean) => ({ bold }) as XlsxCellStyle;

const result = (patch: Partial<XlsxEditResult>): XlsxEditResult =>
  ({
    rev: 1,
    inverse: [],
    patches: [],
    invalidBlocks: [],
    layoutChanged: [],
    sheetsChanged: false,
    partial: false,
    newStyles: null,
    ...patch,
  }) as XlsxEditResult;

function target() {
  return {
    open: { styles: [style(false)] } as unknown as XlsxSessionOpenResult,
    invalidateLayouts: vi.fn(),
    refreshSheets: vi.fn(async () => []),
  };
}

describe("editResultEffects", () => {
  it("newStyles 接在末尾；重放时覆盖尾部；中间漏了不追加", () => {
    const styles = [style(false)];
    expect(appendNewStyles(styles, { from: 1, items: [style(true)] })).toBe(true);
    expect(styles).toHaveLength(2);
    expect(appendNewStyles(styles, { from: 1, items: [style(false), style(true)] })).toBe(true);
    expect(styles.map((s) => s.bold)).toEqual([false, false, true]);
    expect(appendNewStyles(styles, { from: 5, items: [style(true)] })).toBe(false);
    expect(appendNewStyles(styles, null)).toBe(false);
    expect(styles).toHaveLength(3);
  });

  it("layoutChanged → invalidateLayouts；sheetsChanged → refreshSheets；都没有时不调", () => {
    const session = target();
    applyEditResult(session, result({}));
    expect(session.invalidateLayouts).not.toHaveBeenCalled();
    expect(session.refreshSheets).not.toHaveBeenCalled();

    applyEditResult(session, result({ layoutChanged: ["1", "2"], sheetsChanged: true }));
    expect(session.invalidateLayouts).toHaveBeenCalledWith(["1", "2"]);
    expect(session.refreshSheets).toHaveBeenCalledTimes(1);
  });

  it("表清单刷新失败不抛", async () => {
    const session = target();
    session.refreshSheets.mockRejectedValueOnce(new Error("boom"));
    expect(() => applyEditResult(session, result({ sheetsChanged: true }))).not.toThrow();
    await Promise.resolve();
  });
});
