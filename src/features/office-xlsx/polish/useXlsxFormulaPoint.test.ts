// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type { XlsxGridApi, XlsxHit } from "../ui/gridTypes";
import { createFormulaPointController, type XlsxFormulaDraft } from "./useXlsxFormulaPoint";

const SHEETS = [
  { sheetId: "s1", name: "Sheet1", visibility: "visible" },
  { sheetId: "s2", name: "Data", visibility: "visible" },
];

function setup(initial: { text: string; caret: number }) {
  let shown = "s1";
  const api = { requestRepaint: vi.fn(), scrollIntoView: vi.fn() } as unknown as XlsxGridApi;
  const controller = createFormulaPointController(() => ({
    session: { open: { sheets: SHEETS } } as unknown as XlsxSessionHandle,
    sheetId: shown,
    gridApiRef: { current: api },
  }));
  const editor = { ...initial };
  const draft = (text: string, caret: number): XlsxFormulaDraft => ({
    text,
    caret,
    sheetId: "s1",
    row: 0,
    col: 0,
    arrowKeys: true,
    apply(nextText, nextCaret) {
      editor.text = nextText;
      editor.caret = nextCaret;
      controller.formulaPoint.update(draft(nextText, nextCaret));
    },
  });
  /** 模拟用户在编辑框里自己打字。 */
  const type = (chars: string) => {
    editor.text += chars;
    editor.caret = editor.text.length;
    controller.formulaPoint.update(draft(editor.text, editor.caret));
  };
  controller.formulaPoint.update(draft(editor.text, editor.caret));
  return { controller, editor, type, showSheet: (id: string) => (shown = id) };
}

const press = { button: 0, ctrlKey: false } as PointerEvent;
const cell = (row: number, col: number): XlsxHit => ({ area: "cell", row, col, pane: "main" });
const arrowDown = new KeyboardEvent("keydown", { key: "ArrowDown" });

describe("formula point controller", () => {
  it("inserts on press, extends while dragging, and is active only during the press", () => {
    const { controller, editor } = setup({ text: "=SUM(", caret: 5 });
    const drag = controller.interceptPoint(cell(1, 1), press);
    expect(editor).toEqual({ text: "=SUM(B2", caret: 7 });
    expect(controller.formulaPoint.isActive()).toBe(true);
    drag?.move(cell(3, 2), press);
    drag?.end(cell(3, 2), press);
    expect(editor).toEqual({ text: "=SUM(B2:C4", caret: 10 });
    expect(controller.formulaPoint.isActive()).toBe(false);
  });

  it("replaces the pending ref on the next press and prefixes other sheets", () => {
    const { controller, editor, showSheet } = setup({ text: "=SUM(", caret: 5 });
    controller.interceptPoint(cell(1, 1), press)?.end(null, press);
    controller.interceptPoint(cell(5, 0), press)?.end(null, press);
    expect(editor.text).toBe("=SUM(A6");
    showSheet("s2");
    controller.interceptPoint(cell(0, 0), press)?.end(null, press);
    expect(editor.text).toBe("=SUM(Data!A1");
  });

  it("points with arrow keys from the editing cell and stops after the user types", () => {
    const { controller, editor, type } = setup({ text: "=", caret: 1 });
    expect(controller.formulaPoint.handleKey(arrowDown)).toBe(true);
    expect(controller.formulaPoint.handleKey(arrowDown)).toBe(true);
    expect(editor.text).toBe("=A3");
    type("1");
    expect(controller.formulaPoint.handleKey(arrowDown)).toBe(false);
    expect(controller.interceptPoint(cell(9, 9), press)).toBeNull();
  });

  it("leaves the grid alone when not editing a formula", () => {
    const { controller } = setup({ text: "plain", caret: 5 });
    expect(controller.interceptPoint(cell(0, 0), press)).toBeNull();
    controller.formulaPoint.update(null);
    expect(controller.formulaPoint.handleKey(arrowDown)).toBe(false);
  });
});
