import { useTranslation } from "react-i18next";
import type { TerminalShellKind } from "../../../../generated/commands";
import { closeToTrayTextKeys } from "../../../../platform/closeToTrayText";
import { isLinuxHost } from "../../../../platform/hostPlatform";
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
import { SettingsSection, SettingsSelectRow, SettingsTabLayout } from "../../ui/SettingsRows";
import { SettingsInputRow } from "../../ui/SettingsInputRow";
import { SettingsLearnMore } from "../../ui/SettingsLearnMore";
import { useTransientMessage } from "../../ui/useTransientMessage";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { AutostartRow } from "./AutostartRow";
import { HideShortcutRow } from "../general/GeneralTab";

const SHELL_OPTIONS: { value: TerminalShellKind; labelKey: string }[] = [
  { value: "power_shell", labelKey: "system.shell.powershell" },
  { value: "cmd", labelKey: "system.shell.cmd" },
];
/** Linux 上只有 bash：PowerShell / CMD 选项和它们的启动命令都不适用。名称是专有名词，不翻译。 */
const LINUX_SHELL_OPTIONS: { value: TerminalShellKind; label: string }[] = [
  { value: "bash", label: "Bash" },
];

/**
 * 通用 › 窗口与启动：开机启动、关闭主窗口时、Ctrl+H 的作用。
 * 原在「系统」页；Ctrl+H 原在「通用」的无标题大节里。
 * 「关闭主窗口时」的第二项在 Linux 上换一句话（`platform/closeToTrayText.ts`），存的值还是 `tray`。
 * 12-01：页上只有这一节，不再挂与页名重复的「窗口」；关闭行为的说明复述了标题和选项，删掉。
 * Linux 上仍挂一句：没有系统托盘时选「收起窗口，继续运行」会直接退出，这是标题和选项说不出来的。
 */
export function SystemWindowPage() {
  const { t } = useTranslation("settings");
  const values = useUiPreferences((s) => s.values);
  const setPref = useUiPreferences((s) => s.set);
  const closeBehavior = resolveCloseBehavior(values);
  const { message, show } = useTransientMessage();

  const trayText = closeToTrayTextKeys();
  const closeBehaviorOptions: { value: CloseBehavior; label: string }[] = [
    { value: "ask", label: t("system.closeBehavior.option.ask") },
    { value: "tray", label: t(trayText.settingsOption) },
    { value: "exit", label: t("system.closeBehavior.option.exit") },
  ];

  return (
    <SettingsTabLayout>
      <SettingsSection>
        <AutostartRow onError={show} />
        <SettingsSelectRow
          title={t("system.closeBehavior.title")}
          description={trayText.settingsDesc ? t(trayText.settingsDesc) : undefined}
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
    </SettingsTabLayout>
  );
}

/**
 * 系统与插件 › 默认终端：默认 shell 与 PowerShell / CMD 启动命令。
 * 12-01：不挂与页名重复的「终端」；启动参数（-NoExit、/K）这类细节收进了解更多。
 * Linux 上只列出 Bash，不显示两条 Windows 启动命令，也不写偏好。
 */
export function SystemTerminalPage() {
  const { t } = useTranslation("settings");
  const values = useUiPreferences((s) => s.values);
  const setPref = useUiPreferences((s) => s.set);
  const linux = isLinuxHost();
  const defaultShell = defaultTerminalShell(values, linux);
  const powershell =
    terminalCommandLineFor("power_shell", values) ?? DEFAULT_TERMINAL_POWERSHELL_COMMAND_LINE;
  const cmd = terminalCommandLineFor("cmd", values) ?? DEFAULT_TERMINAL_CMD_COMMAND_LINE;
  const shellOptions = linux
    ? LINUX_SHELL_OPTIONS
    : SHELL_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }));

  return (
    <SettingsTabLayout>
      <SettingsSection>
        <SettingsSelectRow
          title={t("system.terminal.title")}
          description={t("system.terminal.desc")}
          value={defaultShell}
          options={shellOptions}
          onChange={(value) => {
            if (!linux) setPref(PREF_KEY_TERMINAL_DEFAULT_SHELL, value);
          }}
        />
        {linux ? null : (
          <>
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
          </>
        )}
      </SettingsSection>
    </SettingsTabLayout>
  );
}
