/**
 * 多个实例共用一个 `<html>` class 观察器（引用计数）。
 *
 * Monaco 主题是全局的：长会话里几十张迷你 diff 卡片各挂一个观察器，切主题时会重复
 * setTheme 几十次。`retain()` 在第一个使用者到来时挂上观察器，最后一个释放时摘掉。
 */
export interface SharedThemeObserver {
  retain(): () => void;
  /** 仅供测试：当前是否挂着观察器。 */
  isActive(): boolean;
}

export function createSharedThemeObserver(onChange: () => void): SharedThemeObserver {
  let users = 0;
  let observer: MutationObserver | null = null;
  return {
    retain() {
      users += 1;
      if (!observer) {
        observer = new MutationObserver(onChange);
        observer.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ["class"],
        });
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        users -= 1;
        if (users === 0) {
          observer?.disconnect();
          observer = null;
        }
      };
    },
    isActive: () => observer !== null,
  };
}
