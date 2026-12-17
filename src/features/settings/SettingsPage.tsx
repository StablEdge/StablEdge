import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { isTeamOnlyHidden } from "./edition";
import {
  DEFAULT_SETTINGS_TAB,
  PREF_KEY_SETTINGS_LAST_PAGE,
  resolveSettingsPage,
  settingsGroupTitleKey,
  settingsPageInfo,
  settingsPageTitleKey,
  visibleSettingsGroups,
  type SettingsPageId,
  type SettingsTab,
} from "./navigation";
import { SettingsNav } from "./SettingsNav";
import { SettingsHostContext, type SettingsHost } from "./settingsHostContext";
import { SETTINGS_PAGE_PANELS } from "./settingsPages";
import { searchSettingsEntries, type SettingsSearchHit } from "./settingsSearch";
import { SettingsSearchResults } from "./SettingsSearchResults";
import { SETTINGS_PANEL_CLASS } from "./ui/settingsStyles";
import { findSearchTarget } from "./ui/settingsSearchTarget";

/** 搜索结果跳过去后，目标行高亮多久。 */
const FLASH_MS = 1000;
const FLASH_CLASSES = ["bg-brand-soft", "transition-colors"];

/**
 * 在面板里按文字找到那一行：小节标题高亮整节，行标题高亮整行。页面上没有同名文字的词条
 * （一类操作），高亮挂了 `settingsSearchTarget` 的元素。
 */
function findRow(panel: HTMLElement, title: string): HTMLElement | null {
  const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeValue?.trim() !== title) continue;
    const element = node.parentElement;
    if (!element) continue;
    if (element.closest("h3")) return element.closest("section") ?? element;
    return element.parentElement?.parentElement ?? element;
  }
  return findSearchTarget(panel, title);
}

function isFindShortcut(event: KeyboardEvent): boolean {
  const mod = event.ctrlKey || event.metaKey;
  return mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f";
}

export function SettingsPage({
  initialTab = DEFAULT_SETTINGS_TAB,
  onTabChange,
  onShowChat,
}: {
  /** 二级页 id、旧 tab key 或 `last`（上次停留的页）。 */
  initialTab?: SettingsTab;
  onTabChange?: (page: SettingsPageId) => void;
  /** 切回对话页（「打开项目」等）；不传时这类操作只改状态不跳页。 */
  onShowChat?: () => void;
}) {
  const host = useMemo<SettingsHost>(() => ({ showChat: onShowChat ?? (() => {}) }), [onShowChat]);
  // 搜索词条里有别的命名空间（`kb:` / `shell:` …），一并加载；不带前缀的键走 settings。
  const { t } = useTranslation(["settings", "kb", "shell", "workspace", "pages"]);
  const hideTeamOnly = isTeamOnlyHidden();
  const groups = useMemo(() => visibleSettingsGroups(hideTeamOnly), [hideTeamOnly]);
  const lastPage = useUiPreferences((s) => s.values[PREF_KEY_SETTINGS_LAST_PAGE]);
  const setPref = useUiPreferences((s) => s.set);

  const [activePage, setActivePage] = useState<SettingsPageId>(() =>
    resolveSettingsPage(initialTab, lastPage, hideTeamOnly),
  );
  const activeGroup = settingsPageInfo(activePage).group;
  const [query, setQuery] = useState("");
  const [flash, setFlash] = useState<{ title: string; seq: number } | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const lastPageRef = useRef(lastPage);
  lastPageRef.current = lastPage;

  // 外部深链换了目标时重新落位。上次停留的页只在此刻读一次，自己写回偏好不触发跳转。
  useEffect(() => {
    setActivePage(resolveSettingsPage(initialTab, lastPageRef.current, hideTeamOnly));
  }, [initialTab, hideTeamOnly]);

  const selectPage = (page: SettingsPageId) => {
    setQuery("");
    setActivePage(page);
    // 「关于」由帮助菜单单独进入，不算设置的停留位置：否则标题栏「设置」会打开「关于」。
    if (page !== "about") setPref(PREF_KEY_SETTINGS_LAST_PAGE, page);
    onTabChange?.(page);
  };

  const hits = useMemo(
    () => (query.trim() ? searchSettingsEntries(query, (key) => t(key), hideTeamOnly) : []),
    [query, t, hideTeamOnly],
  );

  const openHit = (hit: SettingsSearchHit) => {
    selectPage(hit.page);
    if (hit.kind === "item") setFlash({ title: hit.title, seq: Date.now() });
  };

  // Ctrl+F 聚焦搜索框：只在设置页挂载期间生效。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isFindShortcut(event)) return;
      event.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // 跳到搜索命中的那一行：滚到可视区并高亮约 1 秒。面板可能异步加载，下一帧再找。
  useEffect(() => {
    if (!flash) return;
    let row: HTMLElement | null = null;
    const timers: ReturnType<typeof setTimeout>[] = [];
    timers.push(
      setTimeout(() => {
        row = contentRef.current ? findRow(contentRef.current, flash.title) : null;
        if (!row) return;
        row.scrollIntoView?.({ block: "center" });
        row.dataset.settingsFlash = "";
        row.classList.add(...FLASH_CLASSES);
        timers.push(
          setTimeout(() => {
            row?.classList.remove(...FLASH_CLASSES);
            if (row) delete row.dataset.settingsFlash;
          }, FLASH_MS),
        );
      }, 0),
    );
    return () => {
      timers.forEach(clearTimeout);
      row?.classList.remove(...FLASH_CLASSES);
      if (row) delete row.dataset.settingsFlash;
    };
  }, [flash]);

  const ActivePanel = SETTINGS_PAGE_PANELS[activePage];
  const group = groups.find((item) => item.id === activeGroup);
  const multiPage = (group?.pages.length ?? 0) > 1;

  return (
    <div className="sd-system-ui flex-1 overflow-y-auto bg-surface-app p-8 text-fg transition-colors duration-300">
      <div className="max-w-4xl mx-auto">
        {/* 不再有大字「设置」：搜索框和内容直接顶上去（用户 12-17 Q-615b）。 */}
        <div className="flex gap-6">
          <SettingsNav
            groups={groups}
            activePage={activePage}
            activeGroup={activeGroup}
            query={query}
            searchInputRef={searchInputRef}
            onQueryChange={setQuery}
            onSearchSubmit={() => {
              if (hits[0]) openHit(hits[0]);
            }}
            onPageClick={selectPage}
          />

          <div className={SETTINGS_PANEL_CLASS}>
            {query.trim() ? (
              <SettingsSearchResults query={query} hits={hits} onOpen={openHit} />
            ) : (
              // 不再有页头（组名小字 + 页名大标题）：左栏已经选中，页面直接从页签或内容开始（用户 12-17，Q-614 甲）。
              // 页名只留给读屏：面板用 aria-label 标出当前页。
              <div
                ref={contentRef}
                role="region"
                aria-label={
                  multiPage
                    ? t(settingsPageTitleKey(activePage))
                    : t(settingsGroupTitleKey(activeGroup))
                }
                data-testid="settings-page-content"
              >
                <SettingsHostContext.Provider value={host}>
                  <ActivePanel />
                </SettingsHostContext.Provider>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
