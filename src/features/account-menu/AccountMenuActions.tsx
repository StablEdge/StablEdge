import { ICON_SLOT, SlotIcon } from "../../shared/ui/icons";

export interface AccountMenuActionsProps {
  settingsLabel: string;
  logoutLabel: string;
  onSettings: () => void;
  /** 不传则不显示「退出登录」（没有账号登录能力的形态）。 */
  onLogout?: () => void;
}

export function AccountMenuActions({
  settingsLabel,
  logoutLabel,
  onSettings,
  onLogout,
}: AccountMenuActionsProps) {
  return (
    <div className="shrink-0 py-1" data-testid="account-menu-actions">
      <button
        type="button"
        onClick={onSettings}
        className="flex w-full items-center gap-3 px-3 py-2 text-body text-sidebar transition-colors hover:bg-surface-hover hover:text-sidebar-hover"
      >
        <SlotIcon slot={ICON_SLOT.NAV_SETTINGS} size={18} className="shrink-0" />
        <span>{settingsLabel}</span>
      </button>
      {onLogout && (
        <button
          type="button"
          onClick={onLogout}
          className="flex w-full items-center gap-3 px-3 py-2 text-body text-danger transition-colors hover:bg-danger-soft"
        >
          <SlotIcon slot={ICON_SLOT.NAV_LOGOUT} size={18} className="shrink-0" />
          <span>{logoutLabel}</span>
        </button>
      )}
    </div>
  );
}
