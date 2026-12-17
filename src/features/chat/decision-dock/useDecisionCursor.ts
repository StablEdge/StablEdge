import { useState } from "react";

interface Cursor {
  id: string | null;
  index: number;
}

export interface DecisionCursor<T> {
  current: T | null;
  index: number;
  count: number;
  /** 上一件（-1）/ 下一件（+1），首尾循环；只换泡泡里的卡，不滚动对话。 */
  go: (step: number) => void;
}

/**
 * 泡泡里正在答哪一件。光标记卡片 id：列表增删时仍指向同一件；那件答完从列表里消失后，
 * 光标留在原下标，也就自动换成了下一件（末尾的退到新的最后一件）。
 */
export function useDecisionCursor<T extends { id: string }>(
  items: readonly T[],
): DecisionCursor<T> {
  const [cursor, setCursor] = useState<Cursor>({ id: null, index: 0 });
  const count = items.length;
  const found = cursor.id === null ? -1 : items.findIndex((item) => item.id === cursor.id);
  const index = found >= 0 ? found : Math.min(cursor.index, Math.max(count - 1, 0));
  return {
    current: items[index] ?? null,
    index,
    count,
    go: (step) => {
      if (count === 0) return;
      const next = (((index + step) % count) + count) % count;
      setCursor({ id: items[next].id, index: next });
    },
  };
}

interface FlashState {
  count: number;
  flash: number;
}

/**
 * 件数变多（含从无到有）时返回一个新的闪烁序号，胶囊据此重放一轮光晕；件数不变或变少不闪。
 * 按「随 props 调整 state」的写法在渲染中比较，不用副作用。
 */
export function useDecisionFlash(count: number): number {
  const [state, setState] = useState<FlashState>({ count: 0, flash: 0 });
  if (count !== state.count) {
    setState({ count, flash: count > state.count ? state.flash + 1 : state.flash });
  }
  return state.flash;
}
