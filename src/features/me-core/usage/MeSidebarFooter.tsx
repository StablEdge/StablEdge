import { useTranslation } from "react-i18next";
import { AccountMenuTrigger } from "../../account-menu/AccountMenuTrigger";
import { ICON_SLOT, LineChart, SlotIcon } from "../../../shared/ui/icons";
import { SIDEBAR_GUTTER_CLASS } from "../../../shared/ui/sidebarGutter";
import { MeUsageCard } from "./MeUsageCard";
import { useMeUsageCardOpenStore } from "./meUsageCardOpenStore";
import { MeUsageTodayLine } from "./MeUsageTodayLine";

const USAGE_ICON = (
  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-avatar-fallback">
    <LineChart size={14} />
  </div>
);

/**
 * Me 形态的侧栏底部（代替团队版的账户菜单）：只有一行用量框。
 * P-048（用户 12-16 定）：用量框借团队版个人信息框，一行写今天的 tokens 和金额；点它在上方展开热力卡，
 * 默认收起，本机记住。「设置」放在展开卡片的最下面一行，收起时不单列（用户 22:0x 定；标题栏「文件」菜单里的设置照旧）。
 * Me 没有账号，账户菜单里原本只剩宿主扩展槽和「设置」；扩展槽在 Me 里暂不给入口（见 P-030 说明）。
 * 侧栏收起成图标栏时放不下卡片，只留设置图标。
 */
export function MeSidebarFooter({
  sidebarOpen,
  onOpenSettings,
}: {
  sidebarOpen: boolean;
  onOpenSettings: () => void;
}) {
  const { t } = useTranslation("shell");
  const label = t("profile.settings");
  const open = useMeUsageCardOpenStore((state) => state.open);
  const toggle = useMeUsageCardOpenStore((state) => state.toggle);
  if (!sidebarOpen) {
    return (
      <div className={`shrink-0 py-2 ${SIDEBAR_GUTTER_CLASS}`}>
        <button
          type="button"
          onClick={onOpenSettings}
          className="mx-auto flex h-10 w-10 items-center justify-center rounded-lg text-sidebar transition-colors hover:bg-surface-hover hover:text-sidebar-hover"
          title={label}
          aria-label={label}
          data-testid="me-sidebar-settings"
        >
          <SlotIcon slot={ICON_SLOT.NAV_SETTINGS} size={18} className="shrink-0" />
        </button>
      </div>
    );
  }
  return (
    <div className={`flex shrink-0 flex-col gap-1 py-2 ${SIDEBAR_GUTTER_CLASS}`}>
      {open ? (
        <div className="flex flex-col gap-1 rounded-xl bg-sidebar-current pb-1">
          <MeUsageCard />
          <button
            type="button"
            onClick={onOpenSettings}
            className="mx-1 flex h-9 items-center gap-3 rounded-lg px-3 text-body text-sidebar transition-colors hover:bg-fg/[0.07] hover:text-sidebar-hover"
            data-testid="me-sidebar-settings"
          >
            <SlotIcon slot={ICON_SLOT.NAV_SETTINGS} size={16} className="shrink-0" />
            <span>{label}</span>
          </button>
        </div>
      ) : null}
      <AccountMenuTrigger
        sidebarOpen
        open={open}
        displayName={t("meUsage.title")}
        avatarUrl=""
        onToggle={toggle}
        leading={USAGE_ICON}
        label={<MeUsageTodayLine />}
      />
    </div>
  );
}
