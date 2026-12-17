/**
 * 浏览器标签的运行期动作切片（从 `editorStore` 拆出，控制单文件体量）。
 *
 * 这些动作编排“内嵌浏览器标签”的保活 / 导航 / LRU 回收：创建（cold→hot）、
 * 切换显隐、地址栏导航与历史、刷新、保持活跃、外部打开。所有 WebView 句柄
 * 操作经 `browserTabManager`（→ `browser_tab_*` 命令），本切片只做状态编排，
 * 不直接触达 WebView / 文件系统（方案 §6）。
 *
 * 不变量：`state === "hot"` ⟺ 内嵌 WebView 实例存在。新建 / 会话恢复的标签初
 * 始 cold，激活挂载时才由 `ensureBrowserHot` 创建并转 hot。
 */
import { logger } from "../platform/log";
import {
  BROWSER_MAX_HOT_TABS,
  BROWSER_TAB_STATE,
  type BrowserSitePolicy,
} from "../components/editor/constants";
import {
  newBrowserTab,
  browserTabId,
  isBrowserTab,
  deriveBrowserTitle,
  selectHotTabsToDemote,
  type BrowserEditorTab,
  type EditorTab,
} from "./editorTabs";
import { normalizeNavigableUrl, sameTabUrl } from "./browserUrl";
import { errMsg } from "./editorPersistence";
import { useBrowserHistoryStore } from "./browserHistoryStore";
import { trackBrowserLoading } from "./browserLoadingWatchdog";
import { useTapDataStore } from "./tapDataStore";
import { useThemeStore, selectIsDark } from "./themeStore";
import {
  createBrowserWebview,
  setBrowserBounds,
  setBrowserZoom,
  setBrowserVisible,
  setBrowserTheme,
  navigateBrowser,
  goBackBrowser,
  goForwardBrowser,
  closeBrowserWebview,
  openExternalUrl,
  fetchBrowserFavicon,
  isBrowserOverlaySuspended,
  noteOverlayRestoreIntent,
  type BrowserTabBounds,
} from "./browserTabManager";
/** 新建浏览器标签入参。 */
export interface OpenBrowserTabOptions {
  url: string;
  title?: string;
  policy?: BrowserSitePolicy;
  /** 稳定 UUID：Host/agent 工具复用同一内置浏览器标签时传入。 */
  uuid?: string;
  /** 是否同时激活（默认 true）。 */
  activate?: boolean;
  /**
   * 强制新建：跳过"同 URL 已存在则复用"的去重。用于显式的新标签意图——
   * "+" 新建空白页、页面内 `target=_blank` / `window.open` 弹窗转新标签。
   */
  forceNew?: boolean;
  /**
   * 目标浏览器身份（多身份 Cookie 隔离）id；缺省沿用
   * `newBrowserTab` 默认值（`DEFAULT_BROWSER_IDENTITY_ID`）。仅在**新建**
   * 标签时生效——复用已存在标签（同 URL 去重 / 稳定 uuid 复用）不会更换其
   * 已固化的身份，因为已 hot 的标签不能动态换身份（见 `BrowserEditorTab.identityId`
   * 注释）。
   */
  identityId?: string;
}

/** 浏览器标签运行期动作子集（并入 `EditorState`）。 */
export interface BrowserActions {
  openBrowserTab: (options: OpenBrowserTabOptions) => void;
  ensureBrowserHot: (id: string, bounds: BrowserTabBounds) => Promise<void>;
  hideBrowserTab: (id: string) => void;
  /** 临时显示/隐藏 hot 浏览器 WebView（用于主 WebView 弹层避免被原生子视图遮挡）。 */
  setBrowserTabVisible: (id: string, visible: boolean) => void;
  setBrowserTabBounds: (id: string, bounds: BrowserTabBounds) => void;
  /** 设置该 hot 浏览器标签的页面缩放因子（窄分栏 fit-to-width；cold/未就绪 no-op）。 */
  setBrowserTabZoom: (id: string, factor: number) => void;
  navigateBrowserTab: (id: string, rawUrl: string) => void;
  reloadBrowserTab: (id: string) => void;
  browserGoBack: (id: string) => void;
  browserGoForward: (id: string) => void;
  setBrowserKeepAlive: (id: string, keepAlive: boolean) => void;
  openBrowserExternal: (id: string) => void;
  /** 把应用当前明暗主题同步给该 hot 浏览器标签（挂载 / 主题切换时调用）。 */
  syncBrowserTheme: (id: string) => void;
  /** 宿主 `on_navigation` 回传：页面（含站内点击）跳转后同步 url/标签名/历史/favicon。 */
  applyBrowserNavigation: (id: string, rawUrl: string) => void;
  /** 宿主 `on_document_title_changed` 回传：用页面真实 `document.title` 替换按域名推断的标签名。 */
  applyBrowserTitle: (id: string, title: string) => void;
}

/**
 * 在途的 cold→hot 创建，以及创建期间调用方最后一次表达的显隐意图。
 *
 * 创建要等宿主返回才把标签标成 hot；这段窗口里标签体若卸载再挂载（快速切走又切回、
 * 容器从 hidden 恢复），第二次 `ensureBrowserHot` 仍看到 cold，会再发一次创建，宿主
 * 两路并发在 `add_child` 上撞出 "webview already exists"。同一窗口里的 hide 也会因
 * "只对 hot 生效"被吞掉，创建完成后子视图直接盖在已切过去的标签上。
 */
/** 值为创建落定时子视图是否保持显示；失败为 false。 */
const inflightCreates = new Map<string, Promise<boolean>>();
const visibilityDuringCreate = new Map<string, boolean>();

// 仅依赖宿主 store 中本切片实际读写的字段，避免反向 import `EditorState`
// 造成 editorStore ↔ browserTabActions 循环依赖（方案 §6 单向依赖）。
interface BrowserActionsStore {
  tabs: EditorTab[];
  activeKey: string | null;
  setActive: (key: string) => void;
  navigateBrowserTab: (id: string, rawUrl: string) => void;
}
type SetState = (updater: (s: BrowserActionsStore) => Partial<BrowserActionsStore>) => void;
type GetState = () => BrowserActionsStore;

/** 构造浏览器动作切片，复用宿主 store 的 set/get。 */
export function createBrowserActions(set: SetState, get: GetState): BrowserActions {
  const browserTab = (id: string): BrowserEditorTab | undefined => {
    const t = get().tabs.find((x) => x.id === id);
    return t && isBrowserTab(t) ? t : undefined;
  };

  /** 写入 loading 时同步挂 / 撤超时兜底（见 `browserLoadingWatchdog`），转圈必有终态。 */
  const patchBrowser = (id: string, p: Partial<BrowserEditorTab>): void => {
    trackBrowserLoading(id, p.loading, () => patchBrowser(id, { loading: false }));
    set((s) => ({
      tabs: s.tabs.map((t) => (t.id === id && isBrowserTab(t) ? { ...t, ...p } : t)),
    }));
  };

  /** 导航完成后清 loading；失败落 error。统一收口 hot 标签的导航回调。 */
  const runNavigate = (tab: BrowserEditorTab, url: string) => {
    void navigateBrowser(tab, url)
      .then(() => patchBrowser(tab.id, { loading: false }))
      .catch((e) => patchBrowser(tab.id, { loading: false, error: errMsg(e) }));
  };

  /**
   * 后退 / 前进：同文档历史（hash / pushState）与 LRU 冷重建后的空历史都不回传导航事件，
   * 命令返回即收尾 loading；URL / 游标仍由 `applyBrowserNavigation` 按宿主回显追平。 */
  const runHistoryStep = (id: string, delta: -1 | 1) => {
    const tab = browserTab(id);
    const target = tab ? tab.historyIndex + delta : -1;
    if (!tab || tab.state !== BROWSER_TAB_STATE.HOT || target < 0) return;
    if (target >= tab.history.length) return;
    patchBrowser(id, { loading: true });
    void (delta < 0 ? goBackBrowser(tab) : goForwardBrowser(tab))
      .then(() => patchBrowser(id, { loading: false }))
      .catch((e) => patchBrowser(id, { loading: false, error: errMsg(e) }));
  };

  const sameOrigin = (a: string, b: string): boolean => {
    try {
      return new URL(a).origin === new URL(b).origin;
    } catch {
      return a === b;
    }
  };

  /** 记入全局浏览历史（仅 http/https，store 内部按 URL 去重）。 */
  const recordHistory = (url: string) =>
    useBrowserHistoryStore.getState().record(url, deriveBrowserTitle(url));

  /** 应用当前是否为暗色（主题真源 themeStore；system 模式跟随 OS）。 */
  const currentDark = (): boolean => selectIsDark(useThemeStore.getState());

  /** 对 hot 标签下发当前主题同步（cold/未就绪时 no-op）。 */
  const applyTheme = (tab: BrowserEditorTab) => {
    if (tab.state === BROWSER_TAB_STATE.HOT) void setBrowserTheme(tab, currentDark());
  };

  /** 异步抓取 favicon 并回填；带竞态保护（仅当标签仍停在该 URL 时写入）。 */
  const refreshFavicon = (id: string, url: string) => {
    void fetchBrowserFavicon(url).then((favicon) => {
      const t = browserTab(id);
      if (t && t.url === url) patchBrowser(id, { favicon });
      // 访问回写：同源的主页常用网站卡片借此补 / 更新图标（含登录后才出图的站点）。
      useTapDataStore.getState().captureFavicon(url, favicon);
    });
  };

  /** LRU：把超额 hot 标签销毁降级为 cold（当前激活 / keepAlive 豁免）。 */
  const demoteOverflow = () => {
    const { tabs, activeKey } = get();
    const victims = selectHotTabsToDemote(
      tabs.filter(isBrowserTab),
      activeKey,
      BROWSER_MAX_HOT_TABS,
    );
    for (const victim of victims) {
      void closeBrowserWebview(victim);
      patchBrowser(victim.id, { state: BROWSER_TAB_STATE.COLD });
      logger.info(`[browserTab] LRU demote ${victim.id} -> cold`);
    }
  };

  return {
    openBrowserTab: ({
      url,
      title,
      policy,
      uuid,
      activate = true,
      forceNew = false,
      identityId,
    }) => {
      const normalized = normalizeNavigableUrl(url) ?? url;
      const stableId = uuid ? browserTabId(uuid) : null;
      if (stableId) {
        const existing = get().tabs.find(
          (t): t is BrowserEditorTab => isBrowserTab(t) && t.id === stableId,
        );
        if (existing) {
          if (existing.url !== normalized) {
            get().navigateBrowserTab(existing.id, normalized);
          }
          if (activate) get().setActive(existing.id);
          return;
        }
      }
      // 复用：同一页面的标签已存在则仅激活（file 地址忽略盘符大小写与 #；forceNew 跳过）。
      if (!forceNew) {
        const existing = get().tabs.find((t) => isBrowserTab(t) && sameTabUrl(t.url, normalized));
        if (existing) {
          if (activate) get().setActive(existing.id);
          return;
        }
      }
      const tab = newBrowserTab({ url: normalized, title, policy, uuid, identityId });
      set((s) => ({ tabs: [...s.tabs, tab], activeKey: activate ? tab.id : s.activeKey }));
      recordHistory(normalized);
    },

    ensureBrowserHot: async (id, bounds) => {
      const inflight = inflightCreates.get(id);
      if (inflight) {
        visibilityDuringCreate.set(id, true);
        // 创建失败不在这里重试（错误已落到标签上）；创建期间之后又被隐藏也不再抢显示。
        // 否则按本次调用的最新 bounds 走下方 hot 分支。
        if (!(await inflight)) return;
      }
      const tab = browserTab(id);
      if (!tab) return;
      if (tab.state === BROWSER_TAB_STATE.HOT) {
        // 实例存活：重定位并按需显示，保留页面状态；浮层遮挡期间不能主动 show，
        // 否则会把刚隐藏的原生子 WebView 下一帧又抢回来。
        // 被跳过的显示登记给浮层恢复，否则浮层关闭后这个标签不会被重显。
        await setBrowserBounds(tab, bounds);
        if (isBrowserOverlaySuspended()) {
          noteOverlayRestoreIntent(id, true);
        } else {
          await setBrowserVisible(tab, true);
        }
        applyTheme(tab);
        patchBrowser(id, { lastAccessed: Date.now() });
        return;
      }
      patchBrowser(id, { loading: true, error: null });
      visibilityDuringCreate.set(id, true);
      const create = (async () => {
        try {
          await createBrowserWebview(tab, bounds, currentDark());
          const keepVisible = visibilityDuringCreate.get(id) !== false;
          if (isBrowserOverlaySuspended() || !keepVisible) {
            await setBrowserVisible(tab, false);
          }
          // 创建途中才打开的浮层，挂起快照里没有这个标签，恢复时要补上。
          if (keepVisible) noteOverlayRestoreIntent(id, true);
          patchBrowser(id, {
            state: BROWSER_TAB_STATE.HOT,
            loading: false,
            lastAccessed: Date.now(),
          });
          refreshFavicon(id, tab.url);
          demoteOverflow();
          return keepVisible;
        } catch (e) {
          patchBrowser(id, { loading: false, error: errMsg(e) });
          logger.error(`[browserTab] create failed (${id}): ${errMsg(e)}`);
          return false;
        }
      })();
      inflightCreates.set(id, create);
      try {
        await create;
      } finally {
        if (inflightCreates.get(id) === create) {
          inflightCreates.delete(id);
          visibilityDuringCreate.delete(id);
        }
      }
    },

    hideBrowserTab: (id) => {
      if (inflightCreates.has(id)) visibilityDuringCreate.set(id, false);
      noteOverlayRestoreIntent(id, false);
      const tab = browserTab(id);
      if (tab && tab.state === BROWSER_TAB_STATE.HOT) void setBrowserVisible(tab, false);
    },

    setBrowserTabVisible: (id, visible) => {
      if (inflightCreates.has(id)) visibilityDuringCreate.set(id, visible);
      noteOverlayRestoreIntent(id, visible);
      const tab = browserTab(id);
      if (tab && tab.state === BROWSER_TAB_STATE.HOT) void setBrowserVisible(tab, visible);
    },

    setBrowserTabBounds: (id, bounds) => {
      const tab = browserTab(id);
      if (tab && tab.state === BROWSER_TAB_STATE.HOT) void setBrowserBounds(tab, bounds);
    },

    setBrowserTabZoom: (id, factor) => {
      const tab = browserTab(id);
      if (tab && tab.state === BROWSER_TAB_STATE.HOT) void setBrowserZoom(tab, factor);
    },

    navigateBrowserTab: (id, rawUrl) => {
      const tab = browserTab(id);
      if (!tab) return;
      const normalized = normalizeNavigableUrl(rawUrl);
      if (!normalized) {
        patchBrowser(id, { error: "INVALID_URL" });
        return;
      }
      // 截断当前历史游标之后的分支，压入新 URL（浏览器前进历史语义）。
      const history = [...tab.history.slice(0, tab.historyIndex + 1), normalized];
      const originChanged = !sameOrigin(normalized, tab.url);
      patchBrowser(id, {
        url: normalized,
        title: deriveBrowserTitle(normalized),
        error: null,
        loading: true,
        history,
        historyIndex: history.length - 1,
      });
      if (originChanged) refreshFavicon(id, normalized);
      recordHistory(normalized);
      if (tab.state === BROWSER_TAB_STATE.HOT) runNavigate(tab, normalized);
    },

    reloadBrowserTab: (id) => {
      const tab = browserTab(id);
      if (!tab || tab.state !== BROWSER_TAB_STATE.HOT) return;
      patchBrowser(id, { loading: true });
      runNavigate(tab, tab.url);
    },

    browserGoBack: (id) => runHistoryStep(id, -1),

    browserGoForward: (id) => runHistoryStep(id, 1),

    setBrowserKeepAlive: (id, keepAlive) => patchBrowser(id, { keepAlive }),

    openBrowserExternal: (id) => {
      const tab = browserTab(id);
      if (tab) void openExternalUrl(tab.url);
    },

    syncBrowserTheme: (id) => {
      const tab = browserTab(id);
      if (tab) applyTheme(tab);
    },

    applyBrowserNavigation: (id, rawUrl) => {
      const tab = browserTab(id);
      if (!tab || !rawUrl) return;
      // 初始加载 / 自发导航（地址栏、前进后退）的回显：url 未变，仅收尾 loading。
      if (rawUrl === tab.url) {
        if (tab.loading) patchBrowser(id, { loading: false });
        return;
      }
      const adjacentBackIndex =
        tab.historyIndex > 0 && tab.history[tab.historyIndex - 1] === rawUrl
          ? tab.historyIndex - 1
          : null;
      const adjacentForwardIndex =
        tab.historyIndex < tab.history.length - 1 && tab.history[tab.historyIndex + 1] === rawUrl
          ? tab.historyIndex + 1
          : null;
      const adjacentIndex = adjacentBackIndex ?? adjacentForwardIndex;
      if (adjacentIndex !== null) {
        const originChanged = !sameOrigin(rawUrl, tab.url);
        patchBrowser(id, {
          url: rawUrl,
          title: deriveBrowserTitle(rawUrl),
          loading: false,
          error: null,
          historyIndex: adjacentIndex,
        });
        if (originChanged) refreshFavicon(id, rawUrl);
        return;
      }
      // 站内点击等页面自发跳转：宿主已实际导航，前端只追平状态，不再回推命令。
      const originChanged = !sameOrigin(rawUrl, tab.url);
      const history = [...tab.history.slice(0, tab.historyIndex + 1), rawUrl];
      patchBrowser(id, {
        url: rawUrl,
        title: deriveBrowserTitle(rawUrl),
        loading: false,
        error: null,
        history,
        historyIndex: history.length - 1,
      });
      if (originChanged) refreshFavicon(id, rawUrl);
      recordHistory(rawUrl);
    },

    applyBrowserTitle: (id, title) => {
      const tab = browserTab(id);
      const trimmed = title.trim();
      if (!tab || !trimmed || tab.title === trimmed) return;
      patchBrowser(id, { title: trimmed });
      // 全局历史此前以域名占位，拿到真实标题后回填（record 按 URL 去重更新）。
      useBrowserHistoryStore.getState().record(tab.url, trimmed);
    },
  };
}
