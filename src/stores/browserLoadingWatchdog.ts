/**
 * 浏览器标签 `loading` 的终态兜底（ISSUE-0053「一直转圈」）。
 *
 * `loading` 只在三处清掉：命令返回、宿主 `on_navigation` 回显、cold→hot 创建落定。
 * 这三者都可能永远不来——同文档历史（hash / pushState）的后退前进不触发
 * NavigationStarting；LRU 冷重建后的 WebView 没有历史，`history.back()` 是空操作；
 * 宿主创建卡在 WebView2 初始化里迟迟不返回。于是每次把 `loading` 置真都挂一个
 * 超时，到点仍在转就强制落回 `false`；任何一次显式写 `loading` 都会重置或撤销它。
 */

/** loading 最长保持时间；超过即视为「已结束」，不再阻塞地址栏与预览截图。 */
export const BROWSER_LOADING_TIMEOUT_MS = 20_000;

const timers = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * 跟踪一次对 `loading` 的写入：`undefined`（本次没写 loading）忽略；`false` 撤销计时；
 * `true` 重新计时，超时后调用 `expire`（调用方自行确认标签仍在 loading 再清）。
 */
export function trackBrowserLoading(
  id: string,
  loading: boolean | undefined,
  expire: () => void,
): void {
  if (loading === undefined) return;
  const pending = timers.get(id);
  if (pending !== undefined) {
    clearTimeout(pending);
    timers.delete(id);
  }
  if (!loading) return;
  timers.set(
    id,
    setTimeout(() => {
      timers.delete(id);
      expire();
    }, BROWSER_LOADING_TIMEOUT_MS),
  );
}
