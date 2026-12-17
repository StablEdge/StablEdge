import { useTranslation } from "react-i18next";
import { SegmentedChoice, type SegmentedOption } from "../../shared/ui/SegmentedChoice";
import {
  PLUGIN_INSTALL_LAUNCH_MODE,
  type PluginInstallLaunchMode,
} from "./pluginInstallLaunchModel";

const MODES: readonly PluginInstallLaunchMode[] = [
  PLUGIN_INSTALL_LAUNCH_MODE.RESIDENT,
  PLUGIN_INSTALL_LAUNCH_MODE.ON_DEMAND,
];

const LABEL_KEY: Record<PluginInstallLaunchMode, string> = {
  [PLUGIN_INSTALL_LAUNCH_MODE.RESIDENT]: "plugins.install.launchMode.resident",
  [PLUGIN_INSTALL_LAUNCH_MODE.ON_DEMAND]: "plugins.install.launchMode.onDemand",
};

const HINT_KEY: Record<PluginInstallLaunchMode, string> = {
  [PLUGIN_INSTALL_LAUNCH_MODE.RESIDENT]: "plugins.install.launchMode.residentHint",
  [PLUGIN_INSTALL_LAUNCH_MODE.ON_DEMAND]: "plugins.install.launchMode.onDemandHint",
};

export interface PluginInstallLaunchModeRowProps {
  value: PluginInstallLaunchMode;
  disabled: boolean;
  onChange: (value: PluginInstallLaunchMode) => void;
}

/**
 * 安装对话框正文里的「启动方式」一行（有主窗口的插件才出现）。直接摆在正文里、不进折叠区：
 * 用户要求安装页能快捷选择常驻或手动。分段器右边只显示当前选项那一句说明（安装窗改版定稿）。
 */
export function PluginInstallLaunchModeRow({
  value,
  disabled,
  onChange,
}: PluginInstallLaunchModeRowProps) {
  const { t } = useTranslation("kb");
  const label = t("plugins.install.launchMode.label");
  const options: SegmentedOption<PluginInstallLaunchMode>[] = MODES.map((mode) => ({
    value: mode,
    label: t(LABEL_KEY[mode]),
    disabled,
  }));
  return (
    <section aria-label={label} className="text-caption">
      <p className="mb-2 text-fg-muted">{label}</p>
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedChoice value={value} options={options} onChange={onChange} ariaLabel={label} />
        <span className="text-fg-muted">{t(HINT_KEY[value])}</span>
      </div>
    </section>
  );
}
