import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Loader2, Globe, AlertTriangle } from "../../shared/ui/icons";
import { Download, AlertCircle, KeyRound, X } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { useEditorStore, type BrowserEditorTab } from "../../stores/editorStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { useThemeStore, selectIsDark } from "../../stores/themeStore";
import { useBrowserCredentialStore } from "../../stores/browserCredentialStore";
import { browserWebviewTabId } from "../../stores/editorTabs";
import {
  captureBrowserPreview,
  isBrowserOverlaySuspended,
  isBrowserWebviewVisible,
  isCollapsedBrowserBounds,
  type BrowserTabBounds,
} from "../../stores/browserTabManager";
import {
  getBrowserOverlaySuspendedSnapshot,
  subscribeBrowserOverlaySuspend,
} from "../../stores/browserOverlaySuspend";
import { useOverlayBrowserAvoidance } from "../../shared/ui/overlay/browserAvoidance";
import type { BrowserCredentialSummary } from "../../generated/commands";
import { listenHostEvent } from "../../platform/listen";
import { EVENT } from "../../platform/events";
import {
  BROWSER_BOUNDS_ACTIVE_FRAMES,
  BROWSER_BOUNDS_IDLE_POLL_MS,
  BROWSER_BOUNDS_RESYNC_DELAYS_MS,
  BROWSER_DOWNLOAD_TOAST_MS,
  BROWSER_TAB_STATE,
  BROWSER_ZOOM_EPSILON,
} from "./constants";
import { subscribeMainWindowGeometryChanges } from "../../platform/windowGeometryEvents";
import { isInsideSlidingPane, usePaneCloseSlideStore } from "../../stores/paneCloseSlideStore";
import { BROWSER_SURFACE_CLASS } from "./browserSurfaceStyles";
import { computeFitZoom, rectToBounds, sameBounds } from "./browserTabGeometry";

/** 下载完成提示横幅状态。 */
interface DownloadToast {
  fileName: string;
  success: boolean;
}

/**
 * 浏览器标签主体：占位容器 + loading / error 兜底。
 *
 * 真正的页面由内嵌原生 WebView（宿主侧子视图）覆盖在本容器区域之上渲染——
 * 本组件只负责把容器几何同步给宿主：挂载时 `ensureBrowserHot` 创建或显示
 * WebView 并对位，随后用 `requestAnimationFrame` 跟踪容器矩形，**仅在几何
 * 实际变化时**才 `setBrowserTabBounds`。相比只听 ResizeObserver/window resize，
 * rAF 跟踪能同时覆盖「尺寸不变但位置漂移」的场景（窗口缩放推移定宽编辑区、
 * 分栏拖拽、侧栏/工具条增删导致的回流），让内嵌浏览器真正随窗口自适应。
 * 几何稳定后退为低频兜底轮询，由尺寸 / 窗口几何 / 过渡 / 拖拽 / 滚动事件唤醒。
 * 卸载（切走标签 / 收起编辑器）时 `hideBrowserTab` 隐藏实例但**不销毁**（保活）。
 */
export function BrowserTabBody({ tab }: { tab: BrowserEditorTab }) {
  const { t } = useTranslation("editor");
  const ensureHot = useEditorStore((s) => s.ensureBrowserHot);
  const setBounds = useEditorStore((s) => s.setBrowserTabBounds);
  const setZoom = useEditorStore((s) => s.setBrowserTabZoom);
  const hide = useEditorStore((s) => s.hideBrowserTab);
  const applyNav = useEditorStore((s) => s.applyBrowserNavigation);
  const applyTitle = useEditorStore((s) => s.applyBrowserTitle);
  const openBrowserTab = useEditorStore((s) => s.openBrowserTab);
  const syncTheme = useEditorStore((s) => s.syncBrowserTheme);
  const bumpFileTree = useWorkspaceStore((s) => s.bumpFileTree);
  const isDark = useThemeStore(selectIsDark);
  const findCredentialsForDomain = useBrowserCredentialStore((s) => s.findForDomain);
  const autofillCredential = useBrowserCredentialStore((s) => s.autofill);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [downloadToast, setDownloadToast] = useState<DownloadToast | null>(null);
  const [loginPrompt, setLoginPrompt] = useState<BrowserCredentialSummary[] | null>(null);
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const overlaySuspended = useSyncExternalStore(
    subscribeBrowserOverlaySuspend,
    getBrowserOverlaySuspendedSnapshot,
    () => false,
  );
  const { id, identityId } = tab;

  // BrowserTabBody 内部的提示也位于主 WebView DOM；显示前必须走同一套截图占位与
  // 原生子视图挂起，否则下载横幅和登录按钮会被 WebView2 盖住。
  useOverlayBrowserAvoidance(Boolean(downloadToast || loginPrompt?.length));

  const syncZoomFromContainer = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const bounds = rectToBounds(el);
    const dpr = window.devicePixelRatio || 1;
    setZoom(id, computeFitZoom(bounds.width / dpr));
  }, [id, setZoom]);

  // 订阅宿主 webview 事件：on_navigation 追平 url/标签名/历史/favicon；on_document_title_changed
  // 用真实 document.title 替换推断的标签名；on_new_window（_blank / window.open）新建标签并继承
  // 本标签身份（登录态跟着走）；on_download 完成后刷新项目文件树并提示「已保存到工作区」。
  useEffect(() => {
    const webviewId = browserWebviewTabId(id);
    const timers: number[] = [];
    const replayZoomAfterPageSwap = () => {
      // 导航会替换 DOM；分阶段重放页面级 zoom，覆盖普通页面、慢 SPA 与标题较晚更新。
      for (const delay of [150, 600, 1200]) {
        timers.push(window.setTimeout(syncZoomFromContainer, delay));
      }
    };
    const navOff = listenHostEvent(EVENT.HOST.BROWSER_TAB_NAVIGATED, (e) => {
      if (e.payload.tab_id === webviewId) {
        applyNav(id, e.payload.url);
        replayZoomAfterPageSwap();
      }
    });
    const titleOff = listenHostEvent(EVENT.HOST.BROWSER_TAB_TITLE_CHANGED, (e) => {
      if (e.payload.tab_id === webviewId) {
        applyTitle(id, e.payload.title);
        replayZoomAfterPageSwap();
      }
    });
    const openOff = listenHostEvent(EVENT.HOST.BROWSER_TAB_OPEN_REQUESTED, (e) => {
      if (e.payload.tab_id === webviewId) {
        openBrowserTab({ url: e.payload.url, forceNew: true, identityId });
      }
    });
    const dlOff = listenHostEvent(EVENT.HOST.BROWSER_TAB_DOWNLOADED, (e) => {
      if (e.payload.tab_id !== webviewId) return;
      if (e.payload.success) bumpFileTree();
      setDownloadToast({ fileName: e.payload.file_name, success: e.payload.success });
    });
    // 注入脚本检测到可见登录表单（见 `commands::browser_login_detect`）时按域名
    // 查保管箱，命中才展示提示条；未命中静默（避免每个登录页都弹一次空提示）。
    const loginOff = listenHostEvent(EVENT.HOST.BROWSER_TAB_LOGIN_FORM_DETECTED, (e) => {
      if (e.payload.tab_id !== webviewId) return;
      void findCredentialsForDomain(e.payload.domain).then((matches) => {
        if (matches.length > 0) setLoginPrompt(matches);
      });
    });
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
      void navOff.then((fn) => fn());
      void titleOff.then((fn) => fn());
      void openOff.then((fn) => fn());
      void dlOff.then((fn) => fn());
      void loginOff.then((fn) => fn());
    };
  }, [
    id,
    identityId,
    applyNav,
    applyTitle,
    openBrowserTab,
    bumpFileTree,
    syncZoomFromContainer,
    findCredentialsForDomain,
  ]);

  // 标签导航到新页面时清掉上一页面遗留的登录提示条。
  useEffect(() => setLoginPrompt(null), [tab.url]);

  // 应用主题切换时，把当前主题同步给该 hot 浏览器标签（首屏由创建时注入脚本
  // 负责；冷标签 / 未就绪时 syncBrowserTheme 为 no-op）。
  useEffect(() => {
    syncTheme(id);
  }, [id, isDark, syncTheme]);

  // 下载提示横幅自动消失。
  useEffect(() => {
    if (!downloadToast) return;
    const timer = window.setTimeout(() => setDownloadToast(null), BROWSER_DOWNLOAD_TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [downloadToast]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let raf = 0;
    let idleTimer = 0;
    let stableFrames = 0;
    let created = false;
    let last: BrowserTabBounds | null = null;
    let lastZoom = -1;
    let collapsed = false;
    let forceBoundsSync = false;
    let disposed = false;
    let nativeUnlisten: (() => void) | null = null;
    const settleTimers = new Set<number>();

    // 几何可能变化的信号到来时恢复逐帧跟随；稳定 BROWSER_BOUNDS_ACTIVE_FRAMES 帧后
    // 退到低频兜底。收起时也走兜底而不是停死：面积按视口裁剪计算，容器被移出视口
    // 时尺寸不变，ResizeObserver 不一定会唤醒。
    const wake = () => {
      stableFrames = 0;
      if (disposed || raf) return;
      window.clearTimeout(idleTimer);
      idleTimer = 0;
      raf = requestAnimationFrame(tick);
    };
    const scheduleNext = (changed: boolean) => {
      stableFrames = changed ? 0 : stableFrames + 1;
      if (stableFrames < BROWSER_BOUNDS_ACTIVE_FRAMES) {
        raf = requestAnimationFrame(tick);
        return;
      }
      raf = 0;
      idleTimer = window.setTimeout(() => {
        idleTimer = 0;
        raf = requestAnimationFrame(tick);
      }, BROWSER_BOUNDS_IDLE_POLL_MS);
    };

    // 原生窗口缩放的消息循环与主 WebView 的 DOM 布局并非严格同帧。变化过程中
    // rAF 负责持续跟随；跨屏时 Windows 又会分阶段更新窗口位置、DPI 和 DOM 布局，
    // 因此按多个稳定点重发最终矩形，覆盖 A 屏 DPR 暂时滞留到 B 屏的窗口期。
    const requestBoundsResync = () => {
      wake();
      for (const timer of settleTimers) window.clearTimeout(timer);
      settleTimers.clear();
      for (const delay of BROWSER_BOUNDS_RESYNC_DELAYS_MS) {
        const timer = window.setTimeout(() => {
          settleTimers.delete(timer);
          forceBoundsSync = true;
          wake();
        }, delay);
        settleTimers.add(timer);
      }
    };
    const wakeOnDrag = (event: PointerEvent) => {
      if (event.buttons !== 0) wake();
    };
    const resizeObserver = new ResizeObserver(requestBoundsResync);
    resizeObserver.observe(el);
    window.addEventListener("resize", requestBoundsResync);
    window.visualViewport?.addEventListener("resize", requestBoundsResync);
    // 分栏拖拽、侧栏过渡、滚动都可能只移动容器而不改尺寸。
    document.addEventListener("pointermove", wakeOnDrag, true);
    document.addEventListener("transitionrun", wake, true);
    document.addEventListener("transitionend", wake, true);
    document.addEventListener("scroll", wake, true);
    // 滑动开始 / 结束立即复查，不等低频兜底轮询：开始时藏起、结束时按最终位置重显。
    const offPaneSlide = usePaneCloseSlideStore.subscribe(wake);
    void subscribeMainWindowGeometryChanges(requestBoundsResync).then((unlisten) => {
      if (disposed) unlisten();
      else nativeUnlisten = unlisten;
    });

    const tick = () => {
      raf = 0;
      const next = rectToBounds(el);
      const dpr = window.devicePixelRatio || 1;
      // next.width 已乘 dpr（物理像素）；还原回 CSS 宽用于 fit-to-width 计算。
      const zoom = computeFitZoom(next.width / dpr);
      // 对话 keep-alive 用 CSS hidden，容器面积为 0；此时 HWND 仍在，必须 hide，
      // 且不得 ensureHot，否则设置页 / 登录页会被子 WebView 挡住。编辑器滑入 / 滑出期间同样藏起。
      if (isCollapsedBrowserBounds(next) || isInsideSlidingPane(el)) {
        if (!collapsed) {
          collapsed = true;
          hide(id);
        }
        scheduleNext(false);
        return;
      }
      if (collapsed) {
        collapsed = false;
        created = false;
        last = null;
      }
      // 首次挂载恰逢更新弹窗 / 登录清理等浮层时，延后 cold→hot。否则新建命令会
      // 先显示原生子视图再异步 hide，并且它不在浮层打开前的恢复快照中。
      if (!created && isBrowserOverlaySuspended()) {
        raf = requestAnimationFrame(tick);
        return;
      }
      let changed = false;
      if (!created) {
        // 首帧布局完成后创建/显示并对位（只调一次）；缩放在实例就绪后再下发，
        // 否则 cold→hot 的异步建实例期间下发会被宿主 no-op 掉、丢失初始缩放。
        created = true;
        changed = true;
        last = next;
        lastZoom = zoom;
        void ensureHot(id, next).then(() => setZoom(id, zoom));
      } else {
        // 几何变化即跟随；setBounds/setZoom 在 cold/未就绪时为 no-op。
        if (forceBoundsSync || !last || !sameBounds(last, next)) {
          forceBoundsSync = false;
          changed = true;
          last = next;
          setBounds(id, next);
        }
        // 缩放与几何正交（zoom 作用于子视图内容，不改容器矩形），单独判变下发。
        if (Math.abs(lastZoom - zoom) >= BROWSER_ZOOM_EPSILON) {
          changed = true;
          lastZoom = zoom;
          setZoom(id, zoom);
        }
      }
      scheduleNext(changed);
    };
    raf = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.clearTimeout(idleTimer);
      for (const timer of settleTimers) window.clearTimeout(timer);
      settleTimers.clear();
      nativeUnlisten?.();
      offPaneSlide();
      resizeObserver.disconnect();
      window.removeEventListener("resize", requestBoundsResync);
      window.visualViewport?.removeEventListener("resize", requestBoundsResync);
      document.removeEventListener("pointermove", wakeOnDrag, true);
      document.removeEventListener("transitionrun", wake, true);
      document.removeEventListener("transitionend", wake, true);
      document.removeEventListener("scroll", wake, true);
      hide(id);
    };
  }, [id, ensureHot, setBounds, setZoom, hide]);

  // 与 VS Code 的 WebContentsView renderer 一致：真实子视图显示期间周期性维护一张
  // 最近页面快照。浮层打开时可先露出缓存帧再隐藏原生 WebView，避免白屏和闪烁。
  useEffect(() => {
    if (overlaySuspended) return undefined;
    let disposed = false;
    let timer = 0;

    const refresh = async () => {
      const container = containerRef.current;
      const rect = container?.getBoundingClientRect();
      const preview =
        tab.state === BROWSER_TAB_STATE.HOT &&
        !tab.loading &&
        !tab.error &&
        !isBrowserOverlaySuspended() &&
        isBrowserWebviewVisible(tab.id) &&
        rect &&
        rect.width >= 1 &&
        rect.height >= 1
          ? await captureBrowserPreview(tab)
          : null;
      if (disposed) return;
      if (preview) setPreviewDataUrl(preview);
      timer = window.setTimeout(refresh, 1000);
    };

    timer = window.setTimeout(refresh, 250);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [overlaySuspended, tab]);

  return (
    <div ref={containerRef} data-browser-native-surface className={BROWSER_SURFACE_CLASS}>
      {previewDataUrl && (!tab.error || tab.error === "INVALID_URL") ? (
        <img
          src={previewDataUrl}
          alt=""
          aria-hidden="true"
          draggable={false}
          className="pointer-events-none absolute inset-0 h-full w-full select-none object-fill"
        />
      ) : null}
      {/* 原生 WebView 未就绪 / 加载中 / 出错时的兜底层；WebView 显示后覆盖其上。 */}
      {tab.error && tab.error !== "INVALID_URL" ? (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2">
          <AlertTriangle size={20} className="text-amber-600" />
          <span className="text-body">{t("browser.openFailed")}</span>
          <span className="text-body max-w-[80%] truncate">{tab.error}</span>
        </div>
      ) : previewDataUrl ? null : tab.loading ? (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2">
          <Loader2 size={18} className="animate-spin" />
          <span className="text-body">{t("browser.loading")}</span>
        </div>
      ) : (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1">
          <Globe size={18} />
        </div>
      )}
      {/* 原生下载完成的瞬时提示横幅（覆盖在 WebView 之上，自动消失）。 */}
      {downloadToast && (
        <div
          className={`pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 z-10 flex items-center gap-2 rounded-md px-3 py-1.5 text-body shadow-lg ${
            downloadToast.success ? "bg-emerald-600 text-on-accent" : "bg-amber-600 text-on-accent"
          }`}
        >
          {downloadToast.success ? <Download size={14} /> : <AlertCircle size={14} />}
          <span className="max-w-[60vw] truncate">
            {downloadToast.success ? t("browser.downloadSaved") : t("browser.downloadFailed")}
            {downloadToast.fileName ? `：${downloadToast.fileName}` : ""}
          </span>
        </div>
      )}
      {/* 登录表单检测命中保管箱账号时的一键填充提示条（覆盖在 WebView 之上）。 */}
      {loginPrompt && loginPrompt.length > 0 && (
        <div className="absolute left-1/2 top-3 z-10 flex max-w-[90vw] -translate-x-1/2 items-center gap-2 rounded-md border border-line bg-surface-elevated px-3 py-1.5 text-body text-fg shadow-lg">
          <KeyRound size={14} className="shrink-0 text-info" />
          <span className="shrink-0 text-fg-secondary">{t("browser.loginPrompt.title")}</span>
          <div className="flex flex-wrap items-center gap-1.5">
            {loginPrompt.map((cred) => (
              <button
                key={cred.id}
                type="button"
                onClick={() => {
                  void autofillCredential(browserWebviewTabId(id), cred.id);
                  setLoginPrompt(null);
                }}
                className="rounded bg-info-soft px-2 py-1 text-caption text-info transition-colors hover:opacity-80"
              >
                {t("browser.loginPrompt.useAccount", { username: cred.username })}
              </button>
            ))}
          </div>
          <button
            type="button"
            title={t("browser.loginPrompt.dismiss")}
            onClick={() => setLoginPrompt(null)}
            className="shrink-0 rounded p-1 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
          >
            <X size={13} />
          </button>
        </div>
      )}
    </div>
  );
}
