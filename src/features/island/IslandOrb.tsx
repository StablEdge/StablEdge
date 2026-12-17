import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { AssistantOrbVisual } from "../../components/Layout/AssistantOrbButton";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { exitIsland, expandIsland, settleIslandAnchorAfterDrag } from "./islandController";
import { useIslandAggregateStatus } from "./useIslandThreads";

/** 位移超过该像素数即视为拖拽而非点击。 */
const DRAG_THRESHOLD_PX = 4;
/** 单击防抖：这段时间内没有第二击才算单击（展开）；第二击到来即双击（出岛）。 */
const DOUBLE_CLICK_WINDOW_MS = 220;

interface PressState {
  x: number;
  y: number;
  dragged: boolean;
}

/**
 * 桌面小球：整扇窗口就是它。
 *
 * - 按住移动 > 4px → 原生窗口拖拽（松手后轮询锚点写偏好）；
 * - 单击（220ms 内无第二击）→ 展开为胶囊；双击 → 回到工作区；
 * - 状态环统计所有岛对话（取最高优先级）：流式转动 / 等待审批·提问 呼吸红 / 完成未读 小点。
 */
export function IslandOrb() {
  const { t } = useTranslation("shell");
  const status = useIslandAggregateStatus();
  const pressRef = useRef<PressState | null>(null);
  const clickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (clickTimerRef.current) clearTimeout(clickTimerRef.current);
    },
    [],
  );

  const handleClick = useCallback(() => {
    if (clickTimerRef.current) {
      clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
      void exitIsland();
      return;
    }
    clickTimerRef.current = setTimeout(() => {
      clickTimerRef.current = null;
      void expandIsland();
    }, DOUBLE_CLICK_WINDOW_MS);
  }, []);

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0) return;
    pressRef.current = { x: e.clientX, y: e.clientY, dragged: false };
  }, []);

  const onPointerMove = useCallback((e: React.PointerEvent) => {
    const press = pressRef.current;
    if (!press || press.dragged) return;
    if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < DRAG_THRESHOLD_PX) return;
    press.dragged = true;
    if (clickTimerRef.current) {
      clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    void invokeCmd(CMD.WINDOW_START_DRAGGING)
      .then(() => settleIslandAnchorAfterDrag())
      .catch((error) => logger.warn("island drag failed:", error));
  }, []);

  const onPointerUp = useCallback(
    (e: React.PointerEvent) => {
      const press = pressRef.current;
      pressRef.current = null;
      if (!press || press.dragged || e.button !== 0) return;
      handleClick();
    },
    [handleClick],
  );

  const onPointerCancel = useCallback(() => {
    pressRef.current = null;
  }, []);

  const label = t("island.orb.label");
  return (
    <div className="sd-island-orb" data-status={status}>
      <button
        type="button"
        className="sd-siri-orb sd-island-orb__button"
        title={t("island.orb.hint")}
        aria-label={label}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onContextMenu={(e) => e.preventDefault()}
      >
        <AssistantOrbVisual />
      </button>
      <span className="sd-island-orb__ring" aria-hidden="true" />
      <span className="sd-island-orb__dot" aria-hidden="true" />
    </div>
  );
}
