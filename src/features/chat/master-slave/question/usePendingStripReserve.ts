import { useState } from "react";

interface ReserveState {
  masterId: string;
  count: number;
  streaming: boolean;
  /** 待答刚清零、提示条仍占着原位（不可见）。 */
  holding: boolean;
  /** 最近一次显示的件数：占位时照它排版，高度与清零前一致。 */
  shownCount: number;
}

export interface PendingStripReserve {
  /** 提示条要不要占位（显示中或占位中）。 */
  present: boolean;
  /** 只占位、不显示。 */
  holding: boolean;
  /** 排版用的件数。 */
  count: number;
}

/**
 * 输入框上方「待确定」提示条的占位：待答清零时提示条不立刻卸载，而是隐身保留原高度，
 * 直到本对话开始下一轮（流式状态由闲转忙）、或换了问题表才收起。
 *
 * 输入区悬浮在消息列表之上，列表底部按输入区实测高度留空（`--chat-composer-inset`）：
 * 提示条一卸载，输入区变矮、列表底部空位跟着缩，整列消息和贴底滚动都会跳一下。
 * 新一轮开始时列表本来就会把新气泡置顶，那时再收起看不出来；一轮结束时不收（用户可能正在读）。
 */
export function usePendingStripReserve(
  masterId: string,
  count: number,
  streaming: boolean,
): PendingStripReserve {
  const [state, setState] = useState<ReserveState>({
    masterId,
    count,
    streaming,
    holding: false,
    shownCount: count,
  });
  let next = state;
  if (state.masterId !== masterId) {
    next = { masterId, count, streaming, holding: false, shownCount: count };
  } else if (state.count !== count || state.streaming !== streaming) {
    const cleared = count <= 0 && state.count > 0;
    const turnStarted = streaming && !state.streaming;
    const keep = count <= 0 && state.holding && !turnStarted;
    next = {
      masterId,
      count,
      streaming,
      holding: cleared || keep,
      shownCount: count > 0 ? count : state.shownCount,
    };
  }
  // 渲染期间按上一次的值推导（React 推荐的「随 props 调整 state」写法），不多渲染一轮。
  if (next !== state) setState(next);
  return {
    present: count > 0 || next.holding,
    holding: count <= 0 && next.holding,
    count: count > 0 ? count : next.shownCount,
  };
}
