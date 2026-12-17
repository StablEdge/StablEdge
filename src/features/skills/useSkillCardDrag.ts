/**
 * 已装载页 Skill 卡片的指针拖动（鼠标、触控板一样），做法照 `issues/board/useBoardDrag`：
 * 按下后移动超过 `SKILL_DRAG_START_DISTANCE` 才算拖，之前松手仍是点击；Esc 取消；拖完吞掉
 * 紧跟着的那次 click。落点用 `elementFromPoint` 找最近的 `data-skill-drop-kind`（影子标签
 * `pointer-events-none`，不会挡住），结果见 `resolveSkillDrop`。
 *
 * 不用 HTML5 拖放：Tauri 窗口的原生文件拖放会接管 drag 事件，仓库里看板、标签栏、文件树
 * 也都是指针拖动。
 */
import { useCallback, useEffect, useRef, type PointerEvent } from "react";
import type { SkillBundleSummary } from "../../platform/skillInstall";
import { batchIdsFor, isSelectionToggleClick } from "../../shared/ui/selection";
import {
  SKILL_DRAG_CANCEL_KEY,
  SKILL_DRAG_IGNORE_SELECTOR,
  SKILL_DRAG_PRIMARY_BUTTON,
  SKILL_DRAG_START_DISTANCE,
} from "./skillBundleConstants";
import {
  readDropTarget,
  resolveSkillDrop,
  useSkillDragStore,
  type SkillDragState,
  type SkillDropAction,
} from "./skillDrop";
import { useLoadedSkillSelectionStore } from "./useLoadedSkillSelection";

interface Pending {
  skillUuids: string[];
  x: number;
  y: number;
}

interface UseSkillCardDragOptions {
  bundles: readonly SkillBundleSummary[];
  /** 松手时落点有效（`action.kind !== "none"`）才调用。 */
  onDrop: (action: SkillDropAction) => void;
}

function setDrag(drag: SkillDragState | null) {
  useSkillDragStore.setState({ drag });
}

/** 列表宿主挂一次；卡片按下时调用 `start`，列表在捕获阶段用 `consumeClick` 吞掉拖完的那次点击。 */
export function useSkillCardDrag({ bundles, onDrop }: UseSkillCardDragOptions) {
  const pending = useRef<Pending | null>(null);
  /** 刚拖完：吞掉松手后紧跟着的那次 click，免得顺手打开详情或展开合集。 */
  const justDragged = useRef(false);
  const latest = useRef({ bundles, onDrop });
  latest.current = { bundles, onDrop };

  useEffect(() => {
    const locate = (start: Pending, x: number, y: number): SkillDragState => {
      const over = readDropTarget(document.elementFromPoint(x, y));
      const action = resolveSkillDrop(start.skillUuids, over, latest.current.bundles);
      return { skillUuids: start.skillUuids, x, y, over, action };
    };
    const onMove = (event: globalThis.PointerEvent) => {
      const start = pending.current;
      if (!start) return;
      if (!useSkillDragStore.getState().drag) {
        const distance = Math.hypot(event.clientX - start.x, event.clientY - start.y);
        if (distance < SKILL_DRAG_START_DISTANCE) return;
        // 起拖前那一小段移动可能已经选中了文字，清掉。
        window.getSelection()?.removeAllRanges();
      }
      setDrag(locate(start, event.clientX, event.clientY));
    };
    const finish = (commit: boolean) => {
      const live = useSkillDragStore.getState().drag;
      pending.current = null;
      if (!live) return;
      justDragged.current = true;
      window.setTimeout(() => {
        justDragged.current = false;
      }, 0);
      setDrag(null);
      if (commit && live.action.kind !== "none") latest.current.onDrop(live.action);
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== SKILL_DRAG_CANCEL_KEY || !useSkillDragStore.getState().drag) return;
      event.preventDefault();
      finish(false);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey);
      pending.current = null;
      setDrag(null);
    };
  }, []);

  /**
   * 卡片上按下：记下起点，等移动够远才开始拖。按在卡片里的按钮、链接上，或按着 Ctrl / ⌘
   * （那是多选）不算。拖的卡片在多选里时带上整批。
   */
  const start = useCallback((skillUuid: string, event: PointerEvent<HTMLElement>) => {
    if (event.button !== SKILL_DRAG_PRIMARY_BUTTON || isSelectionToggleClick(event)) return;
    if ((event.target as Element).closest(SKILL_DRAG_IGNORE_SELECTOR)) return;
    const selection = useLoadedSkillSelectionStore.getState();
    pending.current = {
      skillUuids: [...batchIdsFor(selection, skillUuid)],
      x: event.clientX,
      y: event.clientY,
    };
  }, []);

  const consumeClick = useCallback(() => justDragged.current, []);

  return { start, consumeClick };
}
