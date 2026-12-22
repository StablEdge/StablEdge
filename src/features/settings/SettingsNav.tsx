import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Search, X } from "../../shared/ui/icons";
import {
  settingsGroupTitleKey,
  settingsPageTitleKey,
  type SettingsGroupId,
  type SettingsGroupInfo,
  type SettingsPageId,
} from "./navigation";
import { SETTINGS_GROUP_ICONS } from "./settingsPages";
import { formatShortcutCombo } from "../../i18n/modKey";
import { isMacOS } from "../../platform/os";

/** 导航项公共样式：选中只换底色、图标转主色，不描边、不加阴影。 */
const NAV_ITEM_CLASS =
  "flex w-full items-center gap-2.5 rounded-chat-control px-2.5 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus";
const NAV_ITEM_IDLE_CLASS = "text-fg-secondary hover:bg-chat-hover";
const NAV_ITEM_ON_CLASS = "bg-chat-block font-medium text-fg";

export interface SettingsNavProps {
  groups: readonly SettingsGroupInfo[];
  activePage: SettingsPageId;
  activeGroup: SettingsGroupId;
  query: string;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onQueryChange: (query: string) => void;
  onSearchSubmit: () => void;
  onPageClick: (page: SettingsPageId) => void;
}

/** 方向键在导航按钮之间移动焦点；Enter / 空格由按钮本身处理（点击）。 */
function moveFocus(container: HTMLElement | null, current: Element | null, step: number) {
  if (!container) return;
  const items = Array.from(container.querySelectorAll<HTMLElement>("[data-settings-nav]"));
  const index = items.findIndex((item) => item === current);
  const next = items[index < 0 ? 0 : Math.min(items.length - 1, Math.max(0, index + step))];
  next?.focus();
}

/** 当前页不在左栏可视区时，把左栏（只滚左栏，不带动右侧）滚到让它居中。 */
function revealActive(list: HTMLElement | null) {
  const item = list?.querySelector<HTMLElement>('[aria-current="page"]');
  if (!list || !item) return;
  const top = item.offsetTop;
  const bottom = top + item.offsetHeight;
  if (top >= list.scrollTop && bottom <= list.scrollTop + list.clientHeight) return;
  list.scrollTop = top - (list.clientHeight - item.offsetHeight) / 2;
}

/**
 * 设置页左栏：顶部搜索框固定，下面所有分组全部展开，分组名只做小标题；只有一页的分组
 * （关于）整行就是入口。左栏比窗口高时单独滚动，切页（含打开设置）时自动滚到当前页。
 * 键盘：Tab 进出，↑↓ 在页之间移动，Enter / 空格打开页。
 */
export function SettingsNav({
  groups,
  activePage,
  activeGroup,
  query,
  searchInputRef,
  onQueryChange,
  onSearchSubmit,
  onPageClick,
}: SettingsNavProps) {
  const { t } = useTranslation("settings");
  const listRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => revealActive(listRef.current), [activePage]);

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    moveFocus(listRef.current, event.target as Element, event.key === "ArrowDown" ? 1 : -1);
  };

  return (
    <nav className="w-[12.5rem] shrink-0" aria-label={t("search.navLabel")}>
      {/* 标题栏 h-9 + 外层上下 p-8：左栏最高到窗口底，超出部分在列表里滚。 */}
      <div className="sticky top-8 flex max-h-[calc(100vh-6.5rem)] flex-col gap-2">
        <div className="relative shrink-0">
          <Search
            size={14}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-subtle"
          />
          <input
            ref={searchInputRef}
            type="search"
            value={query}
            placeholder={t("search.placeholder")}
            aria-label={t("search.placeholder")}
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                onSearchSubmit();
              } else if (event.key === "Escape" && query) {
                event.preventDefault();
                onQueryChange("");
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                document.querySelector<HTMLElement>("[data-settings-result]")?.focus();
              }
            }}
            className="h-8 w-full rounded-chat-control bg-chat-block pl-8 pr-12 text-caption text-fg outline-none transition-colors placeholder:text-fg-subtle focus:bg-chat-field-focus [&::-webkit-search-cancel-button]:hidden"
          />
          {query ? (
            <button
              type="button"
              aria-label={t("search.clear")}
              onClick={() => {
                onQueryChange("");
                searchInputRef.current?.focus();
              }}
              className="absolute right-2 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-fg-subtle hover:text-fg-secondary"
            >
              <X size={12} />
            </button>
          ) : (
            <kbd className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 font-mono text-micro text-fg-subtle">
              {/* macOS 搜索快捷键是 ⌘F；词条写死「Ctrl F」，Windows 原样显示。 */}
              {isMacOS() ? formatShortcutCombo({ key: "F", mod: true }) : t("search.shortcut")}
            </kbd>
          )}
        </div>

        <div
          ref={listRef}
          className="relative -mx-1 min-h-0 space-y-0.5 overflow-y-auto px-1 pb-1"
          onKeyDown={onListKeyDown}
        >
          {groups.map((group) => {
            const isCurrent = activeGroup === group.id;
            const icon = (
              <span className={isCurrent ? "text-brand" : "text-fg-muted"}>
                {SETTINGS_GROUP_ICONS[group.id]}
              </span>
            );
            const title = t(settingsGroupTitleKey(group.id));
            return (
              <div
                key={group.id}
                role="group"
                aria-label={title}
                className={group.separatorBefore ? undefined : "pt-2 first:pt-0"}
              >
                {group.separatorBefore ? (
                  <div role="separator" className="mx-1.5 my-2 h-px bg-chat-divider" />
                ) : null}
                {group.pages.length === 1 ? (
                  <button
                    type="button"
                    data-settings-nav="page"
                    data-settings-group={group.id}
                    aria-current={isCurrent ? "page" : undefined}
                    onClick={() => onPageClick(group.pages[0].id)}
                    className={`${NAV_ITEM_CLASS} h-8 text-body ${isCurrent ? NAV_ITEM_ON_CLASS : NAV_ITEM_IDLE_CLASS}`}
                  >
                    {icon}
                    <span className="min-w-0 flex-1 truncate">{title}</span>
                  </button>
                ) : (
                  <div
                    data-settings-nav-heading={group.id}
                    className="flex h-6 items-center gap-2 px-2.5 text-micro font-semibold text-fg-subtle [&_svg]:h-3.5 [&_svg]:w-3.5"
                  >
                    {icon}
                    <span className="min-w-0 flex-1 truncate">{title}</span>
                  </div>
                )}
                {group.pages.length > 1 ? (
                  <div className="mb-1 flex flex-col gap-px pl-1">
                    {group.pages.map((page) => {
                      const on = page.id === activePage;
                      return (
                        <button
                          key={page.id}
                          type="button"
                          data-settings-nav="page"
                          data-settings-group={group.id}
                          aria-current={on ? "page" : undefined}
                          onClick={() => onPageClick(page.id)}
                          className={`${NAV_ITEM_CLASS} h-7 text-caption ${on ? NAV_ITEM_ON_CLASS : `text-fg-muted ${NAV_ITEM_IDLE_CLASS}`}`}
                        >
                          <span className="min-w-0 flex-1 truncate">
                            {t(settingsPageTitleKey(page.id))}
                          </span>
                          {page.danger ? (
                            <span
                              aria-hidden
                              data-testid="settings-danger-dot"
                              className="h-1.5 w-1.5 shrink-0 rounded-full bg-danger opacity-70"
                            />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    </nav>
  );
}
