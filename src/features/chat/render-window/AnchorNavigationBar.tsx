import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowUp } from "../../../shared/ui/icons";
import { NOTICE_ICON_SIZE } from "../../../shared/ui/NoticeStrip";
import type { Direction } from "./anchorPages";
import type { AnchorNavigation } from "./useAnchorWindow";

const BUTTON =
  "inline-flex items-center gap-1 rounded px-2 py-1 hover:bg-surface-hover hover:text-fg disabled:opacity-50";

interface Props {
  anchor: AnchorNavigation;
  onNavigate: () => void;
}

/** 只在独立历史窗口展示控件，普通尾页仍由滚动哨兵自动加载。 */
export function AnchorNavigationBar({ anchor, onNavigate }: Props) {
  if (!anchor.before && !anchor.after && !anchor.notice) return null;
  return <Controls anchor={anchor} onNavigate={onNavigate} />;
}

function Controls({ anchor, onNavigate }: Props) {
  const { t } = useTranslation("workspace");
  const { t: chat } = useTranslation("chat");
  const { t: messages } = useTranslation("announcements");
  const move = (side: Direction) => {
    onNavigate();
    void anchor.load(side);
  };
  return (
    <div
      className="flex shrink-0 items-center justify-center gap-2 text-caption text-fg-muted"
      aria-busy={anchor.loading}
    >
      {anchor.before && (
        <button
          type="button"
          className={BUTTON}
          disabled={anchor.loading}
          onClick={() => move("before")}
        >
          <ArrowUp size={NOTICE_ICON_SIZE} />
          {chat("message.loadEarlier")}
        </button>
      )}
      {anchor.notice && (
        <span role="status" className="min-w-0 truncate py-1">
          {anchor.notice === "gone"
            ? `${messages("messages.button.text")} · ${chat("tool.status.expired")}`
            : t("search.error")}
        </span>
      )}
      {anchor.after && (
        <button
          type="button"
          className={BUTTON}
          disabled={anchor.loading}
          onClick={() => move("after")}
        >
          <ArrowDown size={NOTICE_ICON_SIZE} />
          {t("search.loadMore")}
        </button>
      )}
    </div>
  );
}
