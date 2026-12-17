/**
 * 全局右键兜底：任何位置都不再弹 WebView 原生菜单；没有自绘菜单的输入框 / 选中文字
 * 交给通用编辑菜单。
 *
 * 为什么用「捕获阶段登记 + 冒泡阶段判定」：自绘菜单（对话资源、终端、文件树、Monaco…）
 * 都在冒泡途中 `preventDefault()`，有的还 `stopPropagation()`。若捕获阶段直接
 * `preventDefault()`，冒泡阶段就分不出谁已自带菜单；若只在冒泡阶段处理，被
 * `stopPropagation()` 截停的事件又漏网。于是捕获阶段先替事件挡掉原生菜单，同时把实例上的
 * `preventDefault` 换成会记「已被认领」的版本；冒泡到 window 时没人认领才弹编辑菜单。
 */

const CLAIMED = new WeakSet<Event>();

function armClaimTracking(event: MouseEvent): void {
  const original = event.preventDefault.bind(event);
  Object.defineProperty(event, "preventDefault", {
    configurable: true,
    value: () => {
      CLAIMED.add(event);
      original();
    },
  });
  original();
}

/** 事件冒泡途中是否已有自绘菜单调过 `preventDefault()`。 */
export function isClaimedByCustomMenu(event: Event): boolean {
  return CLAIMED.has(event);
}

/**
 * 挂上全局兜底；`onUnclaimed` 收到没有任何处理器认领的 contextmenu 事件。
 * 返回卸载函数。
 */
export function installContextMenuGuard(onUnclaimed: (event: MouseEvent) => void): () => void {
  const capture = (event: MouseEvent) => armClaimTracking(event);
  const bubble = (event: MouseEvent) => {
    if (!isClaimedByCustomMenu(event)) onUnclaimed(event);
  };
  window.addEventListener("contextmenu", capture, true);
  window.addEventListener("contextmenu", bubble);
  return () => {
    window.removeEventListener("contextmenu", capture, true);
    window.removeEventListener("contextmenu", bubble);
  };
}
