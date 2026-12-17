import { useEffect, useRef, useState } from "react";

interface NavCursor {
  id: string | null;
  index: number;
}

export interface DecisionNavigator<T> {
  /** 当前指向的那张；列表为空时为 null。 */
  current: T | null;
  /** 当前在列表里的下标（从 0 起）。 */
  index: number;
  count: number;
  /** 上一条（-1）/ 下一条（+1）：首次点只定位当前这张，之后循环前后移动。 */
  go: (step: number) => void;
  /** 定位当前这张（点中间文字、只剩一张时点「查看」）。 */
  revealCurrent: () => void;
}

/**
 * 「依次定位、逐条确认」的导航逻辑，待确定面板的导航条和输入框上方的提醒条共用（统一卡片方案 §2a）。
 *
 * - 光标记卡片 id：列表增删时仍指向同一张；那张处理完从列表里消失后，光标留在原下标，
 *   也就自动指向了下一张（末尾的退到新的最后一张）。
 * - 用户点过导航之后，光标换到新卡时自动定位过去；没点过就不动对话的滚动位置。
 *
 * `reveal` 要求是稳定引用（模块级函数），否则每次渲染都会重跑定位副作用的依赖检查。
 */
export function useDecisionNavigator<T extends { id: string }>(
  items: readonly T[],
  reveal: (item: T) => void,
): DecisionNavigator<T> {
  const [cursor, setCursor] = useState<NavCursor>({ id: null, index: 0 });
  /** 已定位过的卡；为 null 表示用户还没点过导航。 */
  const revealed = useRef<string | null>(null);
  const count = items.length;
  const found = cursor.id === null ? -1 : items.findIndex((item) => item.id === cursor.id);
  const index = found >= 0 ? found : Math.min(cursor.index, Math.max(count - 1, 0));
  const current = items[index] ?? null;

  useEffect(() => {
    if (!current || revealed.current === null || revealed.current === current.id) return;
    revealed.current = current.id;
    reveal(current);
  }, [current, reveal]);

  const revealAt = (next: number) => {
    const target = items[next];
    if (!target) return;
    setCursor({ id: target.id, index: next });
    revealed.current = target.id;
    reveal(target);
  };

  return {
    current,
    index,
    count,
    go: (step) => {
      if (count === 0) return;
      const started = revealed.current !== null;
      revealAt(started ? (((index + step) % count) + count) % count : index);
    },
    revealCurrent: () => revealAt(index),
  };
}
