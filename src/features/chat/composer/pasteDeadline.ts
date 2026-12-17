/**
 * 粘贴等待的期限：到点没结束就调 `onExpire`（撤占位、提示），之后迟到的结果一律丢弃。
 * `settle()` 可重复调用：期限内第一次调用撤掉计时并返回 true，此后一直返回 true；已超时则一直返回 false。
 */
export interface PasteDeadline {
  settle(): boolean;
}

export function startPasteDeadline(ms: number, onExpire: () => void): PasteDeadline {
  let state: "running" | "settled" | "expired" = "running";
  const timer = setTimeout(() => {
    if (state !== "running") return;
    state = "expired";
    onExpire();
  }, ms);
  return {
    settle() {
      if (state === "running") {
        clearTimeout(timer);
        state = "settled";
      }
      return state === "settled";
    },
  };
}
