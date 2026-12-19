import { Bell, ExternalLink, Loader2, ShieldCheck } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { TerminalShellKind } from "../../../../generated/commands";
import { isMacOS } from "../../../../platform/os";
import {
  notificationPermissionCopy,
  useNotificationAuthorization,
} from "../../../../features/notification-permission";
import { SystemPrivacyPanel, useSystemPrivacy } from "../../../../features/system-privacy";
import { useMacPermissionsWizard } from "../../../../features/mac-permissions";
import { useUiPreferences } from "../../../../stores/uiPreferencesStore";
import {
  PREF_KEY_CLOSE_BEHAVIOR,
  resolveCloseBehavior,
  type CloseBehavior,
} from "../../../../components/chrome/closeBehavior";
import {
  DEFAULT_TERMINAL_CMD_COMMAND_LINE,
  DEFAULT_TERMINAL_POWERSHELL_COMMAND_LINE,
  defaultTerminalShell,
  PREF_KEY_TERMINAL_CMD_COMMAND_LINE,
  PREF_KEY_TERMINAL_DEFAULT_SHELL,
  PREF_KEY_TERMINAL_POWERSHELL_COMMAND_LINE,
  terminalCommandLineFor,
} from "../../../../shared/prefs/terminalPrefs";
import {
  SettingsActionButton,
  SettingsControlRow,
  SettingsSection,
  SettingsSelectRow,
  SettingsTabLayout,
} from "../../ui/SettingsRows";
import { SettingsInputRow } from "../../ui/SettingsInputRow";
import { SettingsLearnMore } from "../../ui/SettingsLearnMore";
import { MacLidSection } from "./MacLidSection";
import { useTransientMessage } from "../../ui/useTransientMessage";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { AutostartRow } from "./AutostartRow";
import { HideShortcutRow } from "../general/GeneralTab";
import { DISPLAY_NAME } from "../../../../platform/buildFlavor";

const SHELL_OPTIONS: { value: TerminalShellKind; labelKey: string }[] = [
  { value: "power_shell", labelKey: "system.shell.powershell" },
  { value: "cmd", labelKey: "system.shell.cmd" },
];

/** macOS：系统通知授权的常驻入口（UNUserNotificationCenter，保护清单 §36）。 */
function MacNotificationSection() {
  const { t } = useTranslation("settings");
  const notification = useNotificationAuthorization();
  const notificationCopy = notificationPermissionCopy(notification.authorization);
  return (
    <SettingsSection title={t("system.notification.title")} icon={<Bell size={16} />}>
      <SettingsControlRow
        title={t("system.notification.statusLabel")}
        description={t(notificationCopy.hintKey)}
        hint={t(notificationCopy.statusKey)}
      >
        {notificationCopy.action === "request" ? (
          <SettingsActionButton
            onClick={() => void notification.request()}
            disabled={notification.requesting}
          >
            {notification.requesting ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <Bell size={14} />
            )}
            {t(
              notification.requesting
                ? "system.notification.requesting"
                : "system.notification.enable",
            )}
          </SettingsActionButton>
        ) : null}
        {notificationCopy.action === "openSettings" ? (
          <SettingsActionButton onClick={() => void notification.openSettings()}>
            <ExternalLink size={14} />
            {t("system.notification.openSettings")}
          </SettingsActionButton>
        ) : null}
      </SettingsControlRow>
    </SettingsSection>
  );
}

/** macOS：全量授权向导的手动入口（升级后自动弹过一次，之后在这里重开；保护清单 §36）。 */
function MacPermissionsWizardSection() {
  const { t } = useTranslation("settings");
  const openWizard = useMacPermissionsWizard((s) => s.openWizard);
  return (
    <SettingsSection title={t("macPermissions.settings.title")} icon={<ShieldCheck size={16} />}>
      <SettingsControlRow
        title={t("macPermissions.settings.rowTitle")}
        description={t("macPermissions.settings.rowDesc")}
      >
        <SettingsActionButton onClick={openWizard}>
          <ShieldCheck size={14} />
          {t("macPermissions.settings.open")}
        </SettingsActionButton>
      </SettingsControlRow>
    </SettingsSection>
  );
}

/** macOS：本电脑模式（电脑控制等插件）需要的辅助功能 / 屏幕录制授权的常驻入口。 */
function ComputerControlPrivacySection() {
  const { t } = useTranslation("settings");
  const controller = useSystemPrivacy();
  return (
    <SettingsSection title={t("system.privacy.title")} icon={<ShieldCheck size={16} />}>
      <div className="px-1 py-2">
        <p className="mb-3 text-caption leading-relaxed text-fg-secondary">
          {t("system.privacy.desc", { brand: DISPLAY_NAME })}
        </p>
        <SystemPrivacyPanel controller={controller} />
      </div>
    </SettingsSection>
  );
}

/**
 * 通用 › 窗口与启动：开机启动、关闭主窗口时、Ctrl+H 的作用。
 * 原在「系统」页；Ctrl+H 原在「通用」的无标题大节里。
 * 12-01：页上只有这一节，不再挂与页名重复的「窗口」；关闭行为的说明复述了标题和选项，删掉。
 * macOS 另有授权向导、合盖、系统通知与电脑控制权限几节（mac 分支，Windows 不渲染）；
 * 关闭行为在 macOS 上语义不同（关窗留在程序坞），保留 descMac 说明。
 */
export function SystemWindowPage() {
  const { t } = useTranslation("settings");
  const values = useUiPreferences((s) => s.values);
  const setPref = useUiPreferences((s) => s.set);
  const closeBehavior = resolveCloseBehavior(values);
  const { message, show } = useTransientMessage();
  const macOS = isMacOS();

  const closeBehaviorOptions: { value: CloseBehavior; label: string }[] = [
    { value: "ask", label: t("system.closeBehavior.option.ask") },
    { value: "tray", label: t("system.closeBehavior.option.tray") },
    { value: "exit", label: t("system.closeBehavior.option.exit") },
  ];

  return (
    <SettingsTabLayout>
      <SettingsSection>
        <AutostartRow onError={show} />
        <SettingsSelectRow
          title={t("system.closeBehavior.title")}
          description={macOS ? t("system.closeBehavior.descMac") : undefined}
          value={closeBehavior}
          options={closeBehaviorOptions}
          onChange={(value) => setPref(PREF_KEY_CLOSE_BEHAVIOR, value)}
        />
        <HideShortcutRow />
      </SettingsSection>
      {message ? (
        <InlineAlert tone="danger" role="alert">
          {message}
        </InlineAlert>
      ) : null}
      {macOS ? <MacPermissionsWizardSection /> : null}
      {macOS ? <MacLidSection /> : null}
      {macOS ? <MacNotificationSection /> : null}
      {macOS ? <ComputerControlPrivacySection /> : null}
    </SettingsTabLayout>
  );
}

/**
 * 系统与插件 › 默认终端：默认 shell 与 PowerShell / CMD 启动命令。
 * 12-01：不挂与页名重复的「终端」；启动参数（-NoExit、/K）这类细节收进了解更多。
 * 只有 Windows 有这页：macOS 终端固定 zsh / Bash，导航里不出现（见 `navigation.ts`）。
 */
export function SystemTerminalPage() {
  const { t } = useTranslation("settings");
  const values = useUiPreferences((s) => s.values);
  const setPref = useUiPreferences((s) => s.set);
  const defaultShell = defaultTerminalShell(values);
  const powershell =
    terminalCommandLineFor("power_shell", values) ?? DEFAULT_TERMINAL_POWERSHELL_COMMAND_LINE;
  const cmd = terminalCommandLineFor("cmd", values) ?? DEFAULT_TERMINAL_CMD_COMMAND_LINE;

  return (
    <SettingsTabLayout>
      <SettingsSection>
        <SettingsSelectRow
          title={t("system.terminal.title")}
          description={t("system.terminal.desc")}
          value={defaultShell}
          options={SHELL_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
          onChange={(value) => setPref(PREF_KEY_TERMINAL_DEFAULT_SHELL, value)}
        />
        <SettingsInputRow
          title={t("system.shell.powershell")}
          description={
            <SettingsLearnMore title={t("system.shell.powershell")}>
              {t("system.powershell.desc")}
            </SettingsLearnMore>
          }
          value={powershell}
          placeholder={DEFAULT_TERMINAL_POWERSHELL_COMMAND_LINE}
          onCommit={(value) => setPref(PREF_KEY_TERMINAL_POWERSHELL_COMMAND_LINE, value)}
          onReset={() =>
            setPref(
              PREF_KEY_TERMINAL_POWERSHELL_COMMAND_LINE,
              DEFAULT_TERMINAL_POWERSHELL_COMMAND_LINE,
            )
          }
          resetLabel={t("system.commandLine.reset")}
          resetTitle={t("system.commandLine.resetTitle")}
        />
        <SettingsInputRow
          title={t("system.shell.cmd")}
          description={
            <SettingsLearnMore title={t("system.shell.cmd")}>
              {t("system.cmd.desc")}
            </SettingsLearnMore>
          }
          value={cmd}
          placeholder={DEFAULT_TERMINAL_CMD_COMMAND_LINE}
          onCommit={(value) => setPref(PREF_KEY_TERMINAL_CMD_COMMAND_LINE, value)}
          onReset={() =>
            setPref(PREF_KEY_TERMINAL_CMD_COMMAND_LINE, DEFAULT_TERMINAL_CMD_COMMAND_LINE)
          }
          resetLabel={t("system.commandLine.reset")}
          resetTitle={t("system.commandLine.resetTitle")}
        />
      </SettingsSection>
    </SettingsTabLayout>
  );
}
