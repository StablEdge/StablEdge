/**
 * 「/」菜单的外框部件：顶部分类 tab 行（右侧是分类前缀提示）与底部按键提示栏。
 */
import { LayoutGrid } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { CAPABILITY_MENU_KIND_ICON } from "./capabilityMenuIcons";
import {
  CAP_MENU_FOOT_CLASS,
  CAP_MENU_FOOT_LINK_CLASS,
  CAP_MENU_HINT_CLASS,
  CAP_MENU_KBD_CLASS,
  CAP_MENU_TAB_CLASS,
  CAP_MENU_TAB_COUNT_CLASS,
  CAP_MENU_TAB_ICON_SIZE,
  CAP_MENU_TAB_ON_CLASS,
  CAP_MENU_TABS_CLASS,
} from "./capabilityMenuClasses";
import { CAPABILITY_MENU_KINDS, type CapabilityMenuTab } from "./capabilityMenuRows";

const MENU_I18N = "composer.capMenu.";
const TABS: readonly CapabilityMenuTab[] = ["all", ...CAPABILITY_MENU_KINDS];
const FOOT_KEYS: readonly { kbd: string; key: string }[] = [
  { kbd: "↑↓", key: "select" },
  { kbd: "Enter", key: "pick" },
  { kbd: "→", key: "expand" },
  { kbd: "Esc", key: "close" },
];

export interface CapabilityMenuTabsProps {
  tab: CapabilityMenuTab;
  counts: Record<CapabilityMenuTab, number>;
  onTab: (tab: CapabilityMenuTab) => void;
}

export function CapabilityMenuTabs({ tab, counts, onTab }: CapabilityMenuTabsProps) {
  const { t } = useTranslation("chat");
  return (
    <div className={CAP_MENU_TABS_CLASS} role="tablist">
      {TABS.map((key) => {
        const Icon = key === "all" ? LayoutGrid : CAPABILITY_MENU_KIND_ICON[key];
        const on = key === tab;
        return (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={on}
            tabIndex={-1}
            onClick={() => onTab(key)}
            className={`${CAP_MENU_TAB_CLASS} ${on ? CAP_MENU_TAB_ON_CLASS : ""}`}
          >
            <Icon size={CAP_MENU_TAB_ICON_SIZE} aria-hidden />
            {t(`${MENU_I18N}tab.${key}`)}
            <span className={CAP_MENU_TAB_COUNT_CLASS}>{counts[key]}</span>
          </button>
        );
      })}
      <span className={CAP_MENU_HINT_CLASS}>
        {tab === "all"
          ? t(`${MENU_I18N}hint.all`)
          : t(`${MENU_I18N}hint.scoped`, { prefix: `/${tab}:` })}
      </span>
    </div>
  );
}

export function CapabilityMenuFooter({ onManage }: { onManage: () => void }) {
  const { t } = useTranslation("chat");
  return (
    <div className={CAP_MENU_FOOT_CLASS}>
      {FOOT_KEYS.map(({ kbd, key }) => (
        <span key={key}>
          <kbd className={CAP_MENU_KBD_CLASS}>{kbd}</kbd>
          {t(`${MENU_I18N}foot.${key}`)}
        </span>
      ))}
      <button type="button" tabIndex={-1} className={CAP_MENU_FOOT_LINK_CLASS} onClick={onManage}>
        {t(`${MENU_I18N}foot.manage`)}
        {" ›"}
      </button>
    </div>
  );
}
