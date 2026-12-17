/**
 * 「输入框重新显示了」的统一信号：切页（对话工作区 keep-alive 用 `hidden` 隐藏）、切对话
 * （后台标签的对话视图 `hidden`）、新建对话（新挂载）、岛胶囊展开，输入框都是从没有面积变成有面积。
 * 用 ResizeObserver 盯面积的 0 → 非 0，不必在各页面、各切换入口里分别发「请聚焦」。
 */

export interface DisplayWatcher {
  watch: (el: Element) => void;
  unwatch: (el: Element) => void;
  dispose: () => void;
}

/** 建一个监听器；元素从不显示变为显示时回调 `onShown`。测试注入可手动触发的实现。 */
export type DisplayWatcherFactory = (onShown: (el: Element) => void) => DisplayWatcher;

const NOOP_WATCHER: DisplayWatcher = {
  watch: () => {},
  unwatch: () => {},
  dispose: () => {},
};

function hasArea(rect: DOMRectReadOnly): boolean {
  return rect.width > 0 && rect.height > 0;
}

/** 基于 ResizeObserver 的实现；宿主没有 ResizeObserver 时不监听（只剩切回窗口的恢复）。 */
export function resizeDisplayWatcher(win: Window): DisplayWatcherFactory {
  return (onShown) => {
    const Observer = (win as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    if (typeof Observer !== "function") return NOOP_WATCHER;
    const shown = new WeakMap<Element, boolean>();
    const observer = new Observer((entries) => {
      for (const entry of entries) {
        const now = hasArea(entry.contentRect);
        const before = shown.get(entry.target) ?? false;
        shown.set(entry.target, now);
        if (now && !before) onShown(entry.target);
      }
    });
    return {
      watch: (el) => observer.observe(el),
      unwatch: (el) => {
        observer.unobserve(el);
        shown.delete(el);
      },
      dispose: () => observer.disconnect(),
    };
  };
}
