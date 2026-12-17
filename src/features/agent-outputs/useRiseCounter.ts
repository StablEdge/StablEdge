import { useState } from "react";

export interface RiseCounterOptions {
  /** 此刻变大算不算提醒（如入口圆点没亮时不跳）；默认算。 */
  active?: boolean;
  /**
   * 数值是否已是真实值（如问题表读完之前待答数暂为 0）。未就绪及刚就绪那一下的变化
   * 只当基线，不算提醒；默认就绪。
   */
  ready?: boolean;
}

interface RiseState {
  prev: number;
  ready: boolean;
  rises: number;
}

/**
 * 数值每变大一次计数加一；挂载时的值不算。入口据此轻跳一次、窗口据此弹出提示；
 * 返回 0 表示挂载以来还没变大过。
 */
export function useRiseCounter(value: number, options: RiseCounterOptions = {}): number {
  const { active = true, ready = true } = options;
  const [state, setState] = useState<RiseState>({ prev: value, ready, rises: 0 });
  if (state.prev !== value || state.ready !== ready) {
    const rose = active && ready && state.ready && value > state.prev;
    const next = { prev: value, ready, rises: state.rises + (rose ? 1 : 0) };
    // 渲染期间按上一次的值推导（React 推荐的「随 props 调整 state」写法），不多渲染一轮。
    setState(next);
    return next.rises;
  }
  return state.rises;
}
