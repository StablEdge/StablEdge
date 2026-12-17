import { useCallback, useState } from "react";
import type { TabMenuAnchor, TabMenuEntry } from "../../../shared/ui/TabContextMenu";

/** 键盘（菜单键 / Shift+F10）触发时没有指针坐标，退回到行元素左下角，向右让出这么多。 */
const KEYBOARD_ANCHOR_INSET_X = 8;

export interface QuestionNavMenuState {
  anchor: TabMenuAnchor | null;
  entries: TabMenuEntry[];
}

/**
 * 问题导航来源行的右键菜单状态：一次只开一个，条目由行在打开时给出。
 * 两个回调只用 setMenu，引用恒定：导航行 memo 后不会因它们换新而整表重渲。
 */
export function useQuestionNavMenu() {
  const [menu, setMenu] = useState<QuestionNavMenuState>({ anchor: null, entries: [] });
  const openFromEvent = useCallback(
    (event: React.MouseEvent<HTMLElement>, entries: TabMenuEntry[]) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.clientX === 0 && event.clientY === 0) {
        const rect = event.currentTarget.getBoundingClientRect();
        setMenu({ anchor: { x: rect.left + KEYBOARD_ANCHOR_INSET_X, y: rect.bottom }, entries });
      } else {
        setMenu({ anchor: { x: event.clientX, y: event.clientY }, entries });
      }
    },
    [],
  );
  const close = useCallback(() => setMenu({ anchor: null, entries: [] }), []);
  return { menu, openFromEvent, close };
}
