import { useTranslation } from "react-i18next";
import { ICON_SLOT, SlotIcon } from "../../../shared/ui/icons";
import { SIDEBAR_ICON_CELL_CLASS, SIDEBAR_THREAD_FIRST_COUNT } from "./constants";
import { SIDEBAR_ROW_ICON_SIZE } from "./rowGeometry";
import { LOAD_MORE_CLASS } from "../../../features/chat/sidebarForks/constants";
import { SIDEBAR_ROW_INDENT_CLASS, useSidebarRowDepth } from "./sidebarRowDepth";

interface SidebarListPagerProps {
  /** 范围外还剩几条（按「条」计，fork 随原对话算一条）。 */
  remaining: number;
  canCollapse: boolean;
  onLoadMore: () => void;
  onCollapse: () => void;
}

/** 对话列底部的「加载更多 · 还有 N 条」与「收起」，图标落在 18 宽图标格里，与对话行同列。 */
export function SidebarListPager({
  remaining,
  canCollapse,
  onLoadMore,
  onCollapse,
}: SidebarListPagerProps) {
  const { t } = useTranslation("workspace");
  const rowClass = `${LOAD_MORE_CLASS} ${SIDEBAR_ROW_INDENT_CLASS[useSidebarRowDepth()]}`;
  return (
    <>
      {remaining > 0 && (
        <button
          type="button"
          data-testid="sidebar-load-more"
          aria-label={t("sidebar.loadMoreThreadsCount", { count: remaining })}
          onClick={onLoadMore}
          className={rowClass}
        >
          <span className={SIDEBAR_ICON_CELL_CLASS}>
            <SlotIcon
              slot={ICON_SLOT.SIDEBAR_SHOW_MORE}
              size={SIDEBAR_ROW_ICON_SIZE}
              aria-hidden="true"
            />
          </span>
          {t("sidebar.loadMoreThreads")}
          <span className="ml-auto text-fg-subtle">
            {t("sidebar.threadsRemaining", { count: remaining })}
          </span>
        </button>
      )}
      {canCollapse && (
        <button
          type="button"
          data-testid="sidebar-collapse-threads"
          onClick={onCollapse}
          className={rowClass}
        >
          <span className={SIDEBAR_ICON_CELL_CLASS}>
            <SlotIcon
              slot={ICON_SLOT.SIDEBAR_SHOW_LESS}
              size={SIDEBAR_ROW_ICON_SIZE}
              aria-hidden="true"
            />
          </span>
          {t("sidebar.collapseThreads", { count: SIDEBAR_THREAD_FIRST_COUNT })}
        </button>
      )}
    </>
  );
}
