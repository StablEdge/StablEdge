import { useEffect, useState, type RefObject } from "react";
import { CHAT_SCROLL_ROOT_ATTR } from "./constants";

/** 轮次外层容器（ChatMessageList 的 RoundBlock）与其中每个 turn 的包装。 */
const ROUND_SELECTOR = "[data-round-id]";
const TURN_SELECTOR = "[data-turn-id]";

function findTurn(round: HTMLElement, turnId: string): HTMLElement | null {
  for (const el of round.querySelectorAll<HTMLElement>(TURN_SELECTOR)) {
    if (el.dataset.turnId === turnId) return el;
  }
  return null;
}

/**
 * 系统轮的原位提示条是否已整条滚出滚动容器上沿，且本轮还没滚过吸顶线（滚动容器上沿 +
 * 吸顶槽高度）：是则显示吸顶精简条。先只量外层轮次，本轮顶边滚出容器上沿时才量原位提示条——
 * 离屏轮次带 `content-visibility: auto`，量它内部节点会强制排版整轮。
 *
 * 原位提示条只要还有一截露在容器里就不显示：吸顶槽（上内边距 + 精简条）比单行提示条高，
 * 若按「滚过吸顶线」判定，本轮顶在容器上沿（新一轮发出后的默认位置）时，子代理结果、定时、
 * 插件恢复这类单行提示条一挂载就整条落在吸顶槽里，精简条立刻盖在仍完整可见的原位条上。
 *
 * 除了轮次，还要盯原位提示条本身的尺寸：最新一轮带 `min-height`（占满视口），来信内容
 * 晚到、提示条从空白长成整张卡片时轮次尺寸不变，只盯轮次就收不到通知，会停在挂载那一刻
 * 「提示条还没有内容、整条在容器上沿之上」的判定上，精简条叠在完整卡片上一直不撤。
 *
 * @param anchorRef 吸顶件本身（在轮次容器里），据它找轮次与滚动容器。
 * @param slotRef 吸顶槽（底衬 + 精简条），它的高度就是吸顶线到容器上沿的距离。
 */
export function useRoundLeadStuck(
  anchorRef: RefObject<HTMLElement | null>,
  slotRef: RefObject<HTMLElement | null>,
  leadTurnId: string,
): boolean {
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const round = anchorRef.current?.closest<HTMLElement>(ROUND_SELECTOR);
    const scroller = round?.closest<HTMLElement>(`[${CHAT_SCROLL_ROOT_ATTR}]`);
    if (!round || !scroller) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const top = scroller.getBoundingClientRect().top;
      const line = top + (slotRef.current?.offsetHeight ?? 0);
      const roundRect = round.getBoundingClientRect();
      let next = false;
      if (roundRect.top < top && roundRect.bottom > line) {
        const lead = findTurn(round, leadTurnId);
        next = lead !== null && lead.getBoundingClientRect().bottom <= top;
      }
      setStuck(next);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    schedule();
    scroller.addEventListener("scroll", schedule, { passive: true });
    const resizeObserver = new ResizeObserver(schedule);
    resizeObserver.observe(round);
    const lead = findTurn(round, leadTurnId);
    if (lead) resizeObserver.observe(lead);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", schedule);
      resizeObserver.disconnect();
    };
  }, [anchorRef, slotRef, leadTurnId]);
  return stuck;
}
