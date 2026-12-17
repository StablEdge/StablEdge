import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, RotateCw, ExternalLink, Pin, PinOff } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { useEditorStore, type BrowserEditorTab } from "../../stores/editorStore";
import { useBrowserHistoryStore } from "../../stores/browserHistoryStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { resolveAddressBarUrl } from "../../stores/editorTabs";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { AddressSuggestionList } from "./AddressSuggestionList";
import { BrowserHistoryPanel } from "./BrowserHistoryPanel";
import { BrowserIdentityPicker } from "./BrowserIdentityPicker";
import { BrowserSharedChromeButton } from "./BrowserSharedChromeButton";
import { BROWSER_NEW_TAB_URL, PREF_KEY_BROWSER_SEARCH_ENGINE } from "./constants";

/** 空白新标签页（about:blank）在地址栏显示为空，露出 placeholder。 */
function displayUrl(url: string): string {
  return url === BROWSER_NEW_TAB_URL ? "" : url;
}

/**
 * 浏览器标签工具条：后退 / 前进 / 刷新 + 地址栏 + 保持活跃 + 在系统浏览器打开。Linux 上另有一个
 * 「在专用 Chrome 窗口打开」（`BrowserSharedChromeButton`），别的系统上不画。
 *
 * 地址栏维护本地输入态，回车时提交导航；`tab.url` 外部变化（后退/前进/会话
 * 恢复）时同步回输入框。导航 / 历史 / WebView 操作全部下沉到 editorStore，
 * 本组件不直接持有 WebView 句柄（方案 §6）。
 */
export function BrowserToolbar({ tab }: { tab: BrowserEditorTab }) {
  const { t } = useTranslation("editor");
  const navigate = useEditorStore((s) => s.navigateBrowserTab);
  const reload = useEditorStore((s) => s.reloadBrowserTab);
  const goBack = useEditorStore((s) => s.browserGoBack);
  const goForward = useEditorStore((s) => s.browserGoForward);
  const openExternal = useEditorStore((s) => s.openBrowserExternal);
  const setKeepAlive = useEditorStore((s) => s.setBrowserKeepAlive);
  const loadHistory = useBrowserHistoryStore((s) => s.load);
  const clearHistory = useBrowserHistoryStore((s) => s.clear);
  const searchEngineId = useUiPreferences((s) => s.values[PREF_KEY_BROWSER_SEARCH_ENGINE]);

  const addressWrapRef = useRef<HTMLFormElement | null>(null);
  const addressInputRef = useRef<HTMLInputElement | null>(null);
  const suggestionsOpenRef = useRef(false);
  const [draft, setDraft] = useState(displayUrl(tab.url));
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  useEffect(() => {
    suggestionsOpenRef.current = suggestionsOpen;
  }, [suggestionsOpen]);

  const openSuggestions = useCallback(() => {
    suggestionsOpenRef.current = true;
    setSuggestionsOpen(true);
  }, []);

  const closeSuggestions = useCallback(() => {
    suggestionsOpenRef.current = false;
    setSuggestionsOpen(false);
  }, []);
  // tab.url 外部变化（后退/前进/刷新/恢复）时回填输入框。
  useEffect(() => setDraft(displayUrl(tab.url)), [tab.url]);
  // 挂载时加载持久化的全局浏览历史（store 内部 loaded 守卫保证只读盘一次），
  // 否则重启后历史面板会一直空着直到本次会话产生新访问。
  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  // 原生历史菜单选中 / 清空的事件回流（宿主 `browser_history_menu`）。事件是
  // 全局广播，而每个浏览器标签都各挂一个工具条；用 `activeKey` 守卫，仅当前
  // 激活标签的工具条响应，避免多标签同时导航 / 重复清空。
  useEffect(() => {
    const pickOff = listenHostEvent(EVENT.HOST.BROWSER_HISTORY_MENU_PICK, (e) => {
      if (useEditorStore.getState().activeKey !== tab.id) return;
      if (e.payload) navigate(tab.id, e.payload);
    });
    const clearOff = listenHostEvent(EVENT.HOST.BROWSER_HISTORY_CLEARED, () => {
      if (useEditorStore.getState().activeKey !== tab.id) return;
      // 失败已在 store 里记日志；宿主菜单发起的清除没有可挂提示的位置。
      clearHistory().catch(() => undefined);
    });
    return () => {
      void pickOff.then((off) => off());
      void clearOff.then((off) => off());
    };
  }, [tab.id, navigate, clearHistory]);

  const canBack = tab.historyIndex > 0;
  const canForward = tab.historyIndex < tab.history.length - 1;
  const invalid = tab.error === "INVALID_URL";

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    closeSuggestions();
    // 非 URL 输入（关键词/一句话）按所选搜索引擎兜底转成搜索结果页 URL 再导航，
    // 不再直接判定为 INVALID_URL。
    const resolved = resolveAddressBarUrl(draft, searchEngineId);
    if (resolved) navigate(tab.id, resolved);
  };

  const refocusAddressInput = useCallback(() => {
    // 隐藏原生子 WebView 时宿主会把焦点还给主 WebView；多帧兜底把焦点固定回地址栏，
    // 避免随后恢复浏览器时键盘输入落到网页搜索框。
    for (const delay of [0, 30, 80, 160]) {
      window.setTimeout(() => {
        const el = addressInputRef.current;
        if (!el || !suggestionsOpenRef.current) return;
        if (document.activeElement !== el) el.focus({ preventScroll: true });
      }, delay);
    }
  }, []);

  useEffect(() => {
    if (!suggestionsOpen) return undefined;
    const handlePointerDown = (e: PointerEvent) => {
      const root = addressWrapRef.current;
      if (root && e.target instanceof Node && root.contains(e.target)) return;
      // 建议面板 Portal 到 document.body，不再是 form 的 DOM 后代；必须显式视为
      // 地址栏内部点击，否则 capture 阶段会先卸载按钮，后续 click 无法触发。
      if (e.target instanceof Element && e.target.closest("[data-browser-address-suggestions]")) {
        return;
      }
      closeSuggestions();
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [closeSuggestions, suggestionsOpen]);

  const iconBtn =
    "shrink-0 h-7 w-7 flex items-center justify-center rounded text-fg-muted hover:text-fg-secondary hover:bg-surface-row-hover transition-colors disabled:opacity-30 disabled:hover:bg-transparent";

  return (
    <div className="flex items-center gap-1 border-b border-line-faint px-2 py-1">
      <button
        onClick={() => goBack(tab.id)}
        disabled={!canBack}
        className={iconBtn}
        title={t("browser.back")}
        aria-label={t("browser.back")}
      >
        <ArrowLeft size={15} />
      </button>
      <button
        onClick={() => goForward(tab.id)}
        disabled={!canForward}
        className={iconBtn}
        title={t("browser.forward")}
        aria-label={t("browser.forward")}
      >
        <ArrowRight size={15} />
      </button>
      <button
        onClick={() => reload(tab.id)}
        className={iconBtn}
        title={t("browser.reload")}
        aria-label={t("browser.reload")}
      >
        <RotateCw size={14} className={tab.loading ? "animate-spin" : ""} />
      </button>
      <form ref={addressWrapRef} onSubmit={submit} className="relative min-w-0 flex-1">
        <input
          ref={addressInputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={() => {
            openSuggestions();
            refocusAddressInput();
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              closeSuggestions();
              addressInputRef.current?.blur();
            }
          }}
          spellCheck={false}
          placeholder={t("browser.addressPlaceholder")}
          className={`w-full h-7 rounded border bg-surface-field px-2 text-body text-fg outline-none focus:border-info ${
            invalid ? "border-danger" : "border-line-field"
          }`}
          title={invalid ? t("browser.invalidUrl") : tab.url}
        />
        <AddressSuggestionList
          query={draft}
          open={suggestionsOpen}
          onPick={(url) => {
            setDraft(url);
            closeSuggestions();
            navigate(tab.id, url);
          }}
        />
      </form>
      <BrowserHistoryPanel />
      <BrowserIdentityPicker url={tab.url} identityId={tab.identityId} />
      <button
        onClick={() => setKeepAlive(tab.id, !tab.keepAlive)}
        className={`${iconBtn} ${tab.keepAlive ? "text-info" : ""}`}
        title={tab.keepAlive ? t("browser.keepAlivePinned") : t("browser.keepAlive")}
        aria-label={t("browser.keepAlive")}
      >
        {tab.keepAlive ? <Pin size={14} /> : <PinOff size={14} />}
      </button>
      <BrowserSharedChromeButton url={tab.url} className={iconBtn} />
      <button
        onClick={() => openExternal(tab.id)}
        className={iconBtn}
        title={t("browser.openExternal")}
        aria-label={t("browser.openExternal")}
      >
        <ExternalLink size={14} />
      </button>
    </div>
  );
}
