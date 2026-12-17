/**
 * 浏览器标签的宿主侧生命周期网关：把 `editorStore` 的意图翻译成
 * `browser_tab_*` Tauri 命令调用，并统一日志 / 错误折叠。
 *
 * 进程边界（方案 §6 / 工程化强制要求）：前端不直接持有 WebView 句柄，所有
 * 创建 / 重定位 / 显隐 / 导航 / 销毁都经宿主命令收口；内嵌 WebView 只加载
 * 远端 URL，不继承主 webview 的 Tauri IPC。
 *
 * 副作用纪律：
 * - `create` / `navigate` 可能因 URL 校验失败上抛 → 由调用方落 `error`；
 * - `setBounds` / `setVisible` / `close` 对“WebView 不存在”宿主侧幂等成功，
 *   本层吞错只记日志（冷标签被 LRU 回收后仍可安全调用）。
 */
import { invokeCmd } from "../platform/invoke";
import { CMD } from "../platform/commands";
import { logger } from "../platform/log";
import { errMsg } from "./editorPersistence";
import { browserWebviewTabId, type BrowserEditorTab } from "./editorTabs";

/**
 * 内嵌 WebView 在主窗口内的**物理像素**布局（与宿主 `BrowserTabBounds` 对齐）。
 * 由测量方（`BrowserTabBody.rectToBounds`）用自身 `devicePixelRatio` 换算后
 * 下发，宿主原样使用——换算只发生在测量处，杜绝双比例源错位。
 */
export interface BrowserTabBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** CSS `hidden` / display:none 时测量为 0，此时不得创建或重显子 WebView。 */
export function isCollapsedBrowserBounds(bounds: BrowserTabBounds): boolean {
  return !(bounds.width >= 1 && bounds.height >= 1);
}

const LOG = "browserTab";

/**
 * 宿主侧"当前可见"的浏览器 WebView 集合（按 `tab.id` 记账）。
 *
 * 所有显隐转换（创建即显示 / setVisible / 销毁）都必须经本网关收口，因此该
 * 集合可作为前端的可见性真相源——浮层挂起（`browserOverlaySuspend`）据此
 * 快照"挂起前可见"的标签，恢复时只重显这部分，不会误显示本就隐藏的 hot 标签。
 */
const visibleTabIds = new Set<string>();
let overlaySuspendDepth = 0;
let visibilityGeneration = 0;
const visibilityTasks = new Map<string, Promise<void>>();
const visibilityIntentVersions = new Map<string, number>();
const pendingBoundsByTab = new Map<string, BrowserTabBounds>();
const boundsTasks = new Map<string, Promise<void>>();

/** 当前可见浏览器标签 id 快照（浮层挂起前调用）。 */
export function snapshotVisibleBrowserTabIds(): string[] {
  return [...visibleTabIds];
}

export function isBrowserWebviewVisible(tabId: string): boolean {
  return visibleTabIds.has(tabId);
}

/** 标记主 WebView 浮层正在遮挡内嵌浏览器，生命周期同步期间不得主动重显。 */
export function beginBrowserOverlaySuspend(): void {
  overlaySuspendDepth += 1;
}

/** 解除一层浮层遮挡标记。 */
export function endBrowserOverlaySuspend(): void {
  overlaySuspendDepth = Math.max(0, overlaySuspendDepth - 1);
}

/** 当前是否有主 WebView 浮层要求浏览器子视图保持隐藏。 */
export function isBrowserOverlaySuspended(): boolean {
  return overlaySuspendDepth > 0;
}

/**
 * 浮层关闭时要重显的标签。
 *
 * 挂起那一刻按可见快照填入，之后挂起期间的切标签意图继续改写它：切到浏览器标签时
 * 原生视图不能立刻显示，只登记在这里等恢复；切走则摘掉。只认挂起时的快照会两头出错——
 * 挂起期间切回的网页恢复后永远不显示（标签体已认为创建过，不会再请求），挂起期间
 * 切走的网页恢复后又盖在文件上。
 */
const overlayRestoreTabIds = new Set<string>();

export function seedOverlayRestoreTabIds(tabIds: readonly string[]): void {
  overlayRestoreTabIds.clear();
  for (const id of tabIds) overlayRestoreTabIds.add(id);
}

/** 挂起期间记录调用方的显隐意图；未挂起时无操作。 */
export function noteOverlayRestoreIntent(tabId: string, visible: boolean): void {
  if (overlaySuspendDepth === 0) return;
  if (visible) overlayRestoreTabIds.add(tabId);
  else overlayRestoreTabIds.delete(tabId);
}

export function takeOverlayRestoreTabIds(): string[] {
  const ids = [...overlayRestoreTabIds];
  overlayRestoreTabIds.clear();
  return ids;
}

/** 登出时清掉显隐记账与浮层深度，避免下一会话误恢复上一账号的子视图。 */
export function resetBrowserWebviewSession(): void {
  visibilityGeneration += 1;
  visibleTabIds.clear();
  overlaySuspendDepth = 0;
  visibilityTasks.clear();
  visibilityIntentVersions.clear();
  pendingBoundsByTab.clear();
  boundsTasks.clear();
  overlayRestoreTabIds.clear();
}

/** 创建（或复用）内嵌 WebView 并定位到 bounds 后显示。失败上抛（含 URL 校验）。 */
export async function createBrowserWebview(
  tab: BrowserEditorTab,
  bounds: BrowserTabBounds,
  dark: boolean,
): Promise<void> {
  await invokeCmd(CMD.BROWSER_TAB_CREATE, {
    tabId: browserWebviewTabId(tab.id),
    url: tab.url,
    bounds,
    dark,
    identityId: tab.identityId,
  });
  visibleTabIds.add(tab.id);
}

/**
 * 把应用明暗主题同步给内嵌 WebView（color-scheme / matchMedia shim）。
 * best-effort：WebView 不存在 / 评估失败仅记日志，不上抛。
 */
export async function setBrowserTheme(tab: BrowserEditorTab, dark: boolean): Promise<void> {
  try {
    await invokeCmd(CMD.BROWSER_TAB_SET_THEME, { tabId: browserWebviewTabId(tab.id), dark });
  } catch (e) {
    logger.warn(`[${LOG}] set theme failed (${tab.id}): ${errMsg(e)}`);
  }
}

/** 重定位 / 调整 WebView 区域。WebView 不存在时宿主幂等成功；本层吞错记日志。 */
export async function setBrowserBounds(
  tab: BrowserEditorTab,
  bounds: BrowserTabBounds,
): Promise<void> {
  pendingBoundsByTab.set(tab.id, bounds);
  const currentTask = boundsTasks.get(tab.id);
  if (currentTask) {
    await currentTask;
    if (pendingBoundsByTab.has(tab.id) && !boundsTasks.has(tab.id)) {
      await setBrowserBounds(tab, pendingBoundsByTab.get(tab.id)!);
    }
    return;
  }

  const task = (async () => {
    while (pendingBoundsByTab.has(tab.id)) {
      const latest = pendingBoundsByTab.get(tab.id)!;
      pendingBoundsByTab.delete(tab.id);
      try {
        await invokeCmd(CMD.BROWSER_TAB_SET_BOUNDS, {
          tabId: browserWebviewTabId(tab.id),
          bounds: latest,
        });
      } catch (e) {
        logger.warn(`[${LOG}] set bounds failed (${tab.id}): ${errMsg(e)}`);
      }
    }
  })();
  boundsTasks.set(tab.id, task);
  await task;
  if (boundsTasks.get(tab.id) === task) boundsTasks.delete(tab.id);
}

/**
 * 设置 WebView 页面缩放因子（窄分栏 fit-to-width）。WebView 不存在时宿主幂等
 * 成功；本层吞错记日志（高频 rAF 下发链路不应因偶发失败上抛打断标签生命周期）。
 */
export async function setBrowserZoom(tab: BrowserEditorTab, factor: number): Promise<void> {
  try {
    await invokeCmd(CMD.BROWSER_TAB_SET_ZOOM, { tabId: browserWebviewTabId(tab.id), factor });
  } catch (e) {
    logger.warn(`[${LOG}] set zoom failed (${tab.id}): ${errMsg(e)}`);
  }
}

/** 显示 / 隐藏 WebView（标签切换保活）。吞错记日志。 */
export async function setBrowserVisible(tab: BrowserEditorTab, visible: boolean): Promise<void> {
  const generation = visibilityGeneration;
  const previousVisible = visibleTabIds.has(tab.id);
  const intentVersion = (visibilityIntentVersions.get(tab.id) ?? 0) + 1;
  visibilityIntentVersions.set(tab.id, intentVersion);
  // 快照记录的是“调用方期望可见”，必须在 IPC 入队时立即更新。否则刚排队的 show
  // 尚未完成时又打开一个浮层，快照会漏掉该标签，随后 show 就会穿透浮层。
  if (visible) {
    visibleTabIds.add(tab.id);
  } else {
    visibleTabIds.delete(tab.id);
  }
  const run = async () => {
    try {
      await invokeCmd(CMD.BROWSER_TAB_SET_VISIBLE, {
        tabId: browserWebviewTabId(tab.id),
        visible,
      });
    } catch (e) {
      // 只回滚仍是最新意图的失败；后续 show/hide 已入队时不能覆盖新状态。
      if (
        generation === visibilityGeneration &&
        visibilityIntentVersions.get(tab.id) === intentVersion
      ) {
        if (previousVisible) visibleTabIds.add(tab.id);
        else visibleTabIds.delete(tab.id);
      }
      logger.warn(`[${LOG}] set visible failed (${tab.id}): ${errMsg(e)}`);
    }
  };
  const previous = visibilityTasks.get(tab.id);
  // 首次调用立即发 IPC；仅同一标签已有在途显隐时才排队，保持测试与交互低延迟。
  const task = previous ? previous.catch(() => undefined).then(run) : run();
  visibilityTasks.set(tab.id, task);
  await task;
  if (visibilityTasks.get(tab.id) === task) visibilityTasks.delete(tab.id);
}

/**
 * 获取浏览器页面原生快照，作为子 WebView 显隐切换时的 DOM 占位图。
 * 捕获失败不影响浮层打开：继续沿用上一帧快照或普通加载兜底。
 */
export async function captureBrowserPreview(tab: BrowserEditorTab): Promise<string | null> {
  try {
    return await invokeCmd(CMD.BROWSER_TAB_CAPTURE_PREVIEW, {
      tabId: browserWebviewTabId(tab.id),
    });
  } catch (e) {
    logger.warn(`[${LOG}] capture preview failed (${tab.id}): ${errMsg(e)}`);
    return null;
  }
}

/** 导航到新 URL。失败上抛（含 URL 校验）。 */
export async function navigateBrowser(tab: BrowserEditorTab, url: string): Promise<void> {
  await invokeCmd(CMD.BROWSER_TAB_NAVIGATE, { tabId: browserWebviewTabId(tab.id), url });
}

/** 使用 WebView 原生历史后退。失败上抛，调用方负责落状态。 */
export async function goBackBrowser(tab: BrowserEditorTab): Promise<void> {
  await invokeCmd(CMD.BROWSER_TAB_GO_BACK, { tabId: browserWebviewTabId(tab.id) });
}

/** 使用 WebView 原生历史前进。失败上抛，调用方负责落状态。 */
export async function goForwardBrowser(tab: BrowserEditorTab): Promise<void> {
  await invokeCmd(CMD.BROWSER_TAB_GO_FORWARD, { tabId: browserWebviewTabId(tab.id) });
}

/** 销毁 WebView（关闭标签 / LRU 回收）。吞错记日志。 */
export async function closeBrowserWebview(tab: BrowserEditorTab): Promise<void> {
  // 无论宿主调用成败都视为不可见：实例不存在时宿主侧幂等，记账同样收敛。
  visibleTabIds.delete(tab.id);
  visibilityIntentVersions.set(tab.id, (visibilityIntentVersions.get(tab.id) ?? 0) + 1);
  // close 排在该标签已入队的显隐之后，避免关闭后旧 show 又命中新创建的同 id WebView。
  await visibilityTasks.get(tab.id)?.catch(() => undefined);
  visibilityTasks.delete(tab.id);
  // 同理先排空 bounds，防止 close 后迟到的旧尺寸命中新创建的同 id 实例。
  pendingBoundsByTab.delete(tab.id);
  await boundsTasks.get(tab.id)?.catch(() => undefined);
  boundsTasks.delete(tab.id);
  try {
    await invokeCmd(CMD.BROWSER_TAB_CLOSE, { tabId: browserWebviewTabId(tab.id) });
  } catch (e) {
    logger.warn(`[${LOG}] close failed (${tab.id}): ${errMsg(e)}`);
  }
}

/** 关闭前端标签状态中已不存在的浏览器 WebView，清理幽灵子视图。 */
export async function reconcileBrowserWebviews(tabs: readonly BrowserEditorTab[]): Promise<void> {
  try {
    // 对账/登出关闭必须排在已发出的 show/hide 之后，防止旧 show 越过 close。
    await Promise.allSettled(visibilityTasks.values());
    await invokeCmd(CMD.BROWSER_TAB_RECONCILE, {
      activeTabIds: tabs.map((tab) => browserWebviewTabId(tab.id)),
    });
  } catch (e) {
    logger.warn(`[${LOG}] reconcile failed: ${errMsg(e)}`);
  }
}

/** 在系统默认浏览器中打开 URL（仅 http/https）。吞错记日志。 */
export async function openExternalUrl(url: string): Promise<void> {
  try {
    await invokeCmd(CMD.BROWSER_TAB_OPEN_EXTERNAL, { url });
  } catch (e) {
    logger.warn(`[${LOG}] open external failed: ${errMsg(e)}`);
  }
}

/**
 * 抓取站点 favicon（宿主出网转 data: URL）。best-effort：无图标 / 出错都返回
 * `null`，由调用方回退到默认地球图标，不上抛。
 */
export async function fetchBrowserFavicon(url: string): Promise<string | null> {
  try {
    return await invokeCmd(CMD.BROWSER_TAB_FETCH_FAVICON, { url });
  } catch (e) {
    logger.warn(`[${LOG}] fetch favicon failed: ${errMsg(e)}`);
    return null;
  }
}
