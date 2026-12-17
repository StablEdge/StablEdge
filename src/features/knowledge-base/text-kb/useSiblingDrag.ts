/**
 * 目录树同级拖动排序。Tauri WebView 会拦截原生 HTML5 拖放（见 `platform/localFileDrag.ts`），
 * 所以沿用项目里的纯指针拖拽方案：越过阈值才进入拖拽、幽灵标签跟随光标，松手按光标位置命中落点。
 * 只在同一父节点内命中（行上的分组属性必须相同），跨父移动仍走「移动」对话框。
 */
import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { ReorderAnchor } from "../../../api/storageDocumentsApi";
import {
  DRAG_THRESHOLD_PX,
  GHOST_CURSOR_OFFSET_PX,
  createGhost,
} from "../../../platform/localFileDrag";

/** 可拖动行的标记：值为对象 uuid。 */
export const SIBLING_ROW_ATTR = "data-kb-sibling";
/** 行所属父节点 uuid；只有同组的行之间可以互相放置。 */
export const SIBLING_GROUP_ATTR = "data-kb-sibling-group";

export type DropPosition = "before" | "after";

export interface SiblingDropTarget {
  uuid: string;
  position: DropPosition;
}

export interface SiblingReorder {
  parentUuid: string;
  objectUuid: string;
  anchor: ReorderAnchor;
}

function resolveTarget(x: number, y: number, parentUuid: string): SiblingDropTarget | null {
  const hit =
    typeof document.elementFromPoint === "function" ? document.elementFromPoint(x, y) : null;
  const row = hit?.closest<HTMLElement>(`[${SIBLING_ROW_ATTR}]`);
  if (!row || row.getAttribute(SIBLING_GROUP_ATTR) !== parentUuid) return null;
  const uuid = row.getAttribute(SIBLING_ROW_ATTR);
  if (!uuid) return null;
  const rect = row.getBoundingClientRect();
  return { uuid, position: y < rect.top + rect.height / 2 ? "before" : "after" };
}

/** 拖拽结束后浏览器还会补发一次 click，吞掉它，免得顺手打开了文档。 */
function swallowNextClick(): void {
  const stop = (event: MouseEvent) => {
    event.stopPropagation();
    event.preventDefault();
  };
  window.addEventListener("click", stop, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 0);
}

export function anchorFor(target: SiblingDropTarget): ReorderAnchor {
  return target.position === "before" ? { beforeUuid: target.uuid } : { afterUuid: target.uuid };
}

export function useSiblingDrag(onReorder: (request: SiblingReorder) => void) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [target, setTarget] = useState<SiblingDropTarget | null>(null);
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;

  const start = useCallback(
    (event: ReactPointerEvent, parentUuid: string, objectUuid: string, label: string) => {
      if (event.button !== 0) return;
      // 行内按钮（展开、改名、删除）照常点击，不从那里开始拖。
      if (event.target instanceof Element && event.target.closest("button")) return;
      const startX = event.clientX;
      const startY = event.clientY;
      let ghost: HTMLDivElement | null = null;
      let current: SiblingDropTarget | null = null;

      const onMove = (ev: PointerEvent) => {
        if (!ghost) {
          if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD_PX) return;
          ghost = createGhost(label);
          document.body.style.userSelect = "none";
          setDragging(objectUuid);
        }
        ghost.style.left = `${ev.clientX + GHOST_CURSOR_OFFSET_PX}px`;
        ghost.style.top = `${ev.clientY + GHOST_CURSOR_OFFSET_PX}px`;
        const next = resolveTarget(ev.clientX, ev.clientY, parentUuid);
        current = next && next.uuid !== objectUuid ? next : null;
        setTarget(current);
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove, true);
        window.removeEventListener("pointerup", onUp, true);
        if (!ghost) return;
        ghost.remove();
        document.body.style.userSelect = "";
        setDragging(null);
        setTarget(null);
        swallowNextClick();
        if (current) onReorderRef.current({ parentUuid, objectUuid, anchor: anchorFor(current) });
      };

      window.addEventListener("pointermove", onMove, true);
      window.addEventListener("pointerup", onUp, true);
    },
    [],
  );

  return { dragging, target, start };
}

export type SiblingDragModel = ReturnType<typeof useSiblingDrag>;
