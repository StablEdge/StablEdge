import { History } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { useBrowserHistoryStore } from "../../stores/browserHistoryStore";
import { invokeCmd } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { logger } from "../../platform/log";
import { errMsg } from "../../stores/editorPersistence";
import { UnreadBadge } from "../../shared/ui/UnreadBadge";
import { UNREAD_BADGE_TONE } from "../../shared/ui/unreadBadgeConstants";

/**
 * 传给原生历史菜单的最多条数。原生 OS 菜单不宜过长（宿主侧还会再截断到更小
 * 的展示上限），这里只取最近若干条，避免序列化上千条进 IPC。
 */
const HISTORY_MENU_FEED_MAX = 20;

/** 条数角标挂在按钮右上角（工具栏会裁掉按钮外的部分，只外探 4px）。 */
const HISTORY_BADGE_CLASS = "pointer-events-none absolute -right-1 -top-1";

/**
 * 全局浏览历史入口（History 按钮 + 条数徽标）。
 *
 * 点击后弹出**原生菜单**（宿主 `browser_history_menu`）：原生 OS 菜单是独立顶层
 * 窗口，能浮在编辑区原生子 WebView 之上，无需像旧 DOM 下拉层那样隐藏整个浏览器
 * 页面。选中某项 / 清空历史由宿主经 `EVENT.HOST.BROWSER_HISTORY_*` 事件回流，
 * 在 `BrowserToolbar` 统一落地（导航 / 清空），故本组件不再持有列表 / 搜索 / 回调。
 */
export function BrowserHistoryPanel() {
  const { t } = useTranslation("editor");
  const entries = useBrowserHistoryStore((s) => s.entries);

  const iconBtn =
    "shrink-0 h-7 w-7 flex items-center justify-center rounded text-fg-muted hover:text-fg-secondary hover:bg-surface-row-hover transition-colors";

  // 历史按钮 title 带条数，提升「这里有历史可看」的可发现性（>99 折叠为 99+）。
  const count = entries.length;
  const countLabel = count > 99 ? "99+" : String(count);
  const historyTitle =
    count > 0
      ? t("browser.historyCount", { title: t("browser.history"), count: countLabel })
      : t("browser.history");

  const openMenu = () => {
    const items = entries
      .slice(0, HISTORY_MENU_FEED_MAX)
      .map((e) => ({ url: e.url, title: e.title }));
    invokeCmd(CMD.BROWSER_HISTORY_MENU, { itemsJson: JSON.stringify(items) }).catch((e) =>
      logger.error(`弹出历史菜单失败: ${errMsg(e)}`),
    );
  };

  return (
    <button
      onClick={openMenu}
      className={`${iconBtn} relative`}
      title={historyTitle}
      aria-label={historyTitle}
    >
      <History size={14} />
      {/* 只是个数，不催人：灰色角标（设计稿 11-12 ⑳）。 */}
      <UnreadBadge count={count} tone={UNREAD_BADGE_TONE.NEUTRAL} className={HISTORY_BADGE_CLASS} />
    </button>
  );
}
