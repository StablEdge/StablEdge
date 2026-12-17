/**
 * 「列表里新出现了哪些、走掉了哪些」的比对（N4 待答问题、N7 企业待处理通知共用）。
 *
 * 第一次拿到列表只记下、不算新出现，免得启动时把积压的全提醒一遍；之后每次拿到新列表，把新出现的
 * 交给 `onAppear`，把不在了的 key 交给 `onLeave`（答了、处理了：撤回系统通知、移出提示条）。
 * 登出时 `reset` 回到「还没拿到过」。
 */
export interface AppearWatcher<T> {
  /** 拿到一份新列表（只含要提醒的那些）。 */
  observe: (items: readonly T[]) => void;
  reset: () => void;
}

export function createAppearWatcher<T>(
  keyOf: (item: T) => string,
  onAppear: (items: readonly T[]) => void,
  onLeave: (keys: readonly string[]) => void,
): AppearWatcher<T> {
  let seen: Set<string> | null = null;
  return {
    observe: (items) => {
      const next = new Set(items.map(keyOf));
      const previous = seen;
      seen = next;
      if (!previous) return;
      const fresh = items.filter((item) => !previous.has(keyOf(item)));
      const gone = [...previous].filter((key) => !next.has(key));
      if (gone.length > 0) onLeave(gone);
      if (fresh.length > 0) onAppear(fresh);
    },
    reset: () => {
      seen = null;
    },
  };
}
