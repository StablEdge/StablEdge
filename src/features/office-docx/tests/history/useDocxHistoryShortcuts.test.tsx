/**
 * 统一撤销栈的按键判定：Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z 与原生 beforeinput 归到撤销 / 重做；
 * 普通输入框保留原生撤销。编辑器内的拦截与写盘见 useDocxHistoryEditor.test.tsx。
 */
import { describe, expect, it } from "vitest";

import { historyInputOf, historyShortcutOf } from "../../history/docxHistoryKeys";
import { REDO, UNDO, ctrl } from "./__fixtures__/useDocxHistorySetup";

describe("history shortcuts", () => {
  const field = () => document.createElement("input");
  it.each([
    [ctrl("z"), UNDO],
    [ctrl("Z", { shiftKey: true }), REDO],
    [ctrl("y"), REDO],
    [{ key: "z", metaKey: true }, UNDO],
    [{ key: "z", metaKey: true, shiftKey: true }, REDO],
    [ctrl("y", { shiftKey: true }), null],
    [ctrl("z", { altKey: true }), null],
    [ctrl("z", { isComposing: true }), null],
    [{ key: "z" }, null],
    [ctrl("s"), null],
  ])("%o → %s", (init, expected) => {
    const event = {
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      isComposing: false,
      target: null,
      ...init,
    };
    expect(historyShortcutOf(event)).toBe(expected);
  });

  it("leaves input / textarea alone (native undo for comment and author fields)", () => {
    expect(
      historyShortcutOf({
        ...ctrl("z"),
        metaKey: false,
        shiftKey: false,
        altKey: false,
        isComposing: false,
        target: field(),
      }),
    ).toBeNull();
    expect(
      historyInputOf({ inputType: "historyUndo", target: document.createElement("textarea") }),
    ).toBeNull();
    expect(historyInputOf({ inputType: "historyUndo", target: null })).toBe(UNDO);
    expect(historyInputOf({ inputType: "historyRedo", target: null })).toBe(REDO);
    expect(historyInputOf({ inputType: "insertText", target: null })).toBeNull();
  });
});
