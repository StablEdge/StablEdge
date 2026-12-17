import { useTranslation } from "react-i18next";
import { ICON_SLOT, SlotIcon } from "../../../shared/ui/icons";
import { SIDEBAR_NAV_ICON_SIZE } from "../sidebarNavItems";

/** 「新建项目」：与一级导航同一套行几何（px-3 + gap-3 + 18 图标），放在第二条分割线下、项目列表前。 */
export function SidebarNewProjectButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation("workspace");
  return (
    <button
      type="button"
      data-testid="sidebar-new-project"
      onClick={onClick}
      className="flex w-full min-w-0 items-center gap-3 rounded-lg px-3 py-2.5 text-body text-fg-history-inactive transition-colors hover:bg-surface-hover hover:text-fg"
      title={t("sidebar.newProject")}
    >
      <SlotIcon
        slot={ICON_SLOT.SIDEBAR_NEW_PROJECT}
        size={SIDEBAR_NAV_ICON_SIZE}
        className="shrink-0"
      />
      <span className="truncate">{t("sidebar.newProject")}</span>
    </button>
  );
}
