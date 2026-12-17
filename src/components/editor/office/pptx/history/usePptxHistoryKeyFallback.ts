/**
 * 焦点掉到页面上（没有任何控件持有焦点）时的撤销 / 重做快捷键。
 *
 * 保存、撤销 / 重做按钮变灰这两种丢焦点已由 office-save 的 officeEditorFocus 统一归还。
 * 剩下的情况（点了工具栏空白处、下拉框收起等）焦点仍会落在 body 上，这时按键到不了
 * 编辑器根节点，Ctrl+Z / Ctrl+Y 就没反应。
 * 这里补一条：最后一次点击或聚焦发生在本编辑器里、之后没去过别处，按键仍然算本编辑器的。
 * 焦点在别的控件上（对话框、文件树、另一个编辑器）时绝不接管。
 */
import { useEffect, useRef } from "react";

import { OFFICE_EDITOR_ATTR } from "../../../../../features/office-save/constants";
import { pptxHistoryShortcutOf } from "./pptxHistoryKeys";
import type { PptxHistoryDirection } from "./pptxHistoryStore";

/** 当前没有任何控件持有焦点（焦点在 body 上或为空）。 */
function noControlFocused(active: Element | null): boolean {
  return active === null || active === document.body || active === document.documentElement;
}

/**
 * @param root 编辑器里的任意一个节点（用它找到带 OFFICE_EDITOR_ATTR 的编辑器根节点）。
 */
export function usePptxHistoryKeyFallback(
  root: HTMLElement | null,
  onShortcut: (direction: PptxHistoryDirection) => void,
): void {
  const latest = useRef(onShortcut);
  latest.current = onShortcut;

  useEffect(() => {
    const editor = root?.closest<HTMLElement>(`[${OFFICE_EDITOR_ATTR}]`);
    if (!editor) return;
    // 最后一次点击 / 聚焦是不是在本编辑器里。
    let owns = false;
    const track = (event: Event) => {
      owns = event.target instanceof Node && editor.contains(event.target);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (!owns || event.defaultPrevented || !noControlFocused(document.activeElement)) return;
      const direction = pptxHistoryShortcutOf(event);
      if (!direction) return;
      event.preventDefault();
      latest.current(direction);
    };
    document.addEventListener("focusin", track, true);
    document.addEventListener("pointerdown", track, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("focusin", track, true);
      document.removeEventListener("pointerdown", track, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [root]);
}
