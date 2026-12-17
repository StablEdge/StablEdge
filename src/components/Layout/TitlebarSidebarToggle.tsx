import { useTranslation } from "react-i18next";
import { ICON_SLOT, SlotIcon } from "../../shared/ui/icons";

/** 标题栏左侧的侧栏展开 / 收起按钮。 */
export function TitlebarSidebarToggle({
  sidebarOpen,
  onToggle,
}: {
  sidebarOpen: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation("shell");
  return (
    <button
      data-window-control="true"
      data-sidebar-toggle
      onClick={onToggle}
      className="flex h-7 w-7 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg-secondary"
      title={sidebarOpen ? t("sidebar.collapse") : t("sidebar.expand")}
      aria-label={sidebarOpen ? t("sidebar.collapse") : t("sidebar.expand")}
    >
      {sidebarOpen ? (
        <SlotIcon slot={ICON_SLOT.TITLEBAR_SIDEBAR_COLLAPSE} size={16} />
      ) : (
        <SlotIcon slot={ICON_SLOT.TITLEBAR_SIDEBAR_EXPAND} size={16} />
      )}
    </button>
  );
}
