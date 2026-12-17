import { useTranslation } from "react-i18next";
import { Loader2, Plus, Settings } from "../../shared/ui/icons";
import { PageIconButton, PagePrimaryButton } from "../../shared/ui/PageHeader";
import { PAGE_HEADER_SMALL_ICON_SIZE } from "../../shared/ui/pageHeaderStyles";
import { PAGE_TOUR_TARGET } from "../usage-intro/pageTours";
import { MasterSwitch } from "./RemoteControlPageSections";
import { openAccessSettings, type ConnectorControl } from "./useConnectorControl";

/**
 * 一级页标题行右侧：总开关（「接收中 / 已暂停」+ 开关，M3）+「设置」小图标 +「添加渠道」。
 *
 * 开关仍走 `useConnectorControl.toggle`（保存配置 → 从关到开时启动连接器）；从开到关先由页面
 * 弹确认（`onToggle`），忙时禁用。
 */
export function RemoteControlHeaderActions({
  control,
  onToggle,
  onAdd,
}: {
  /** 配置还没读到、或还没有账号时为 `null`：不给总开关。 */
  control: ConnectorControl | null;
  onToggle: (next: boolean) => void;
  onAdd?: () => void;
}) {
  const { t } = useTranslation("kb");
  return (
    <>
      {/* 总开关和「设置」包一层，页面导览把它们当一步讲；间距和外层一致。 */}
      <div
        className="flex items-center gap-1.5"
        data-usage-intro-target={PAGE_TOUR_TARGET.REMOTE_CONTROLS}
      >
        {control?.busy && (
          <Loader2 size={PAGE_HEADER_SMALL_ICON_SIZE} className="animate-spin text-fg-muted" />
        )}
        {control && (
          <MasterSwitch enabled={control.enabled} busy={control.busy} onToggle={onToggle} />
        )}
        <PageIconButton label={t("channel.statusBar.settings")} onClick={openAccessSettings}>
          <Settings size={PAGE_HEADER_SMALL_ICON_SIZE} />
        </PageIconButton>
      </div>
      {onAdd && (
        <PagePrimaryButton onClick={onAdd} data-usage-intro-target={PAGE_TOUR_TARGET.REMOTE_ADD}>
          <Plus size={PAGE_HEADER_SMALL_ICON_SIZE} />
          {t("channel.remoteControl.add")}
        </PagePrimaryButton>
      )}
    </>
  );
}
