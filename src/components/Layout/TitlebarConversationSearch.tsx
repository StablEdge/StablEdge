import { ICON_SLOT, SlotIcon } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { CONVERSATION_SEARCH_SHORTCUT } from "../../features/conversation-search/constants";
import { formatShortcut } from "../../i18n/modKey";
import { openConversationSearchModal } from "../../features/conversation-search";
import { USAGE_INTRO_TARGET_SEARCH } from "../../features/usage-intro";

export function TitlebarConversationSearch() {
  const { t } = useTranslation("workspace");
  const title = t("toolbar.search");

  return (
    <button
      data-window-control="true"
      data-usage-intro-target={USAGE_INTRO_TARGET_SEARCH}
      type="button"
      onClick={() => openConversationSearchModal()}
      className="relative flex h-7 w-full min-w-0 items-center justify-center rounded-md bg-[var(--titlebar-search-bg)] px-8 text-caption text-fg-muted outline-none"
      title={title}
      aria-label={title}
    >
      <SlotIcon
        slot={ICON_SLOT.TITLEBAR_SEARCH}
        size={14}
        className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-muted"
      />
      <span className="flex min-w-0 items-center gap-2 whitespace-nowrap">
        <span className="truncate">{t("toolbar.searchPlaceholder")}</span>
        {/* 搜索框被挤窄时先收起快捷键提示，只留「搜索」二字。 */}
        <span className="hidden rounded bg-surface px-1.5 py-0.5 text-micro leading-none text-fg-subtle @[17rem]:inline">
          {formatShortcut(CONVERSATION_SEARCH_SHORTCUT)}
        </span>
      </span>
    </button>
  );
}
