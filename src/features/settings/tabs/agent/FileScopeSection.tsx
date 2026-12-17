import { useTranslation } from "react-i18next";
import type { RemotePermission } from "../../../../generated/commands";
import { useConfigStore, type AccessScope } from "../../../../stores/configStore";
import { hostTextKey } from "../../../../platform/linuxTextKeys";
import { BUILD_CAPS, CLI_BIN } from "../../../../platform/buildFlavor";
import { logger } from "../../../../platform/log";
import { SettingsSection, SettingsSelectRow, SettingsToggleRow } from "../../ui/SettingsRows";
import { SettingsLearnMore } from "../../ui/SettingsLearnMore";

/** 宿主缺省档：只读。 */
const CLI_PROFILE_DEFAULT: RemotePermission = "read-only";

export interface FileScopeSectionProps {
  onError: (message: string) => void;
}

/**
 * Agent 文件访问范围。写入 `user_config.access_scope` 后宿主会立刻
 * `fs_guard.reconfigure`：受限档只放通知识库与用户数据目录（其余走询问），
 * 全局档只拦系统核心目录。
 *
 * 同区还有「Agent 读终端日志」（`agent_reads_user_terminal_logs`）：
 * 关闭后宿主文件网关只放行 Agent 自己命令的终端日志。12-01：说明缩成一行，原文进了解更多。
 *
 * 两处写入都只提交自己那一个字段（store 以宿主最新值为底合并），失败时 store
 * 保持原值、控件随之回到保存前，并经 `onError` 把原因显示在本页状态行。
 *
 * 12-01 复核：安全页把这两行接在「确认卡等待时长」下面同一张列表里（`FileScopeRows`），
 * 不再另起一节——两节都没标题，中间只剩一段空白、没有分隔线。全局档的「排除系统核心目录」
 * 已由列表下的提示框说，行内不再重复；受限档的名字说不清范围，行内仍写一句。
 *
 * 0.4.6（Q-318 S1）同列表再加「命令行无人值守权限」（`cli_unattended_profile`）：
 * 只读以外的档位在行内常显警示——exec / ACP 会在这一档内替用户批准。没有终端桥的形态
 * （Me 0.4.6 不带命令行）不显示这一行，免得用户照着敲一个不存在的命令。
 */
export function FileScopeSection({ onError }: FileScopeSectionProps) {
  return (
    <>
      <SettingsSection>
        <FileScopeRows onError={onError} />
      </SettingsSection>
      <FileScopeWarning />
    </>
  );
}

/** 全局档提示框；放在承载 `FileScopeRows` 的列表下面。 */
export function FileScopeWarning() {
  const { t } = useTranslation("settings");
  const scope = useConfigStore((s) => s.config?.accessScope);
  if (scope !== "full") return null;
  return (
    <div className="rounded-lg border border-warning-border bg-warning-soft px-3 py-2 text-caption text-warning transition-colors duration-300">
      {t(hostTextKey("agent.scope.fullWarning"))}
    </div>
  );
}

/** 文件访问范围与读终端日志两行，不带外壳，由调用方放进列表。 */
export function FileScopeRows({ onError }: FileScopeSectionProps) {
  const config = useConfigStore((s) => s.config);
  const saving = useConfigStore((s) => s.saving);
  const updateScope = useConfigStore((s) => s.updateScope);
  const saveConfig = useConfigStore((s) => s.saveConfig);
  const { t } = useTranslation("settings");

  if (!config) return null;

  const reportFailure = (field: string) => (reason: unknown) => {
    logger.error(`[settings/agent] save ${field} failed`, reason);
    onError(t("agent.behavior.saveFailed", { error: String(reason) }));
  };

  const setScope = (scope: AccessScope) => {
    updateScope(scope).catch(reportFailure("accessScope"));
  };

  const setReadsUserTerminalLogs = (next: boolean) => {
    saveConfig({ agentReadsUserTerminalLogs: next }).catch(
      reportFailure("agentReadsUserTerminalLogs"),
    );
  };

  const cliProfile: RemotePermission = config.cliUnattendedProfile ?? CLI_PROFILE_DEFAULT;
  const setCliProfile = (next: RemotePermission) => {
    saveConfig({ cliUnattendedProfile: next }).catch(reportFailure("cliUnattendedProfile"));
  };

  return (
    <>
      <SettingsSelectRow
        title={t("agent.scope.title")}
        description={
          config.accessScope === "restricted" ? t("agent.scope.restricted.desc") : undefined
        }
        value={config.accessScope}
        options={[
          { value: "restricted" as AccessScope, label: t("agent.scope.restricted.title") },
          { value: "full" as AccessScope, label: t("agent.scope.full.title") },
        ]}
        disabled={saving}
        onChange={setScope}
      />
      <SettingsToggleRow
        title={t("agent.terminalLogs.title")}
        description={
          <>
            {t("agent.terminalLogs.desc")}
            <SettingsLearnMore title={t("agent.terminalLogs.title")}>
              {t("agent.terminalLogs.descDetail")}
            </SettingsLearnMore>
          </>
        }
        checked={config.agentReadsUserTerminalLogs}
        disabled={saving}
        onChange={setReadsUserTerminalLogs}
      />
      {BUILD_CAPS.TUI_BRIDGE && (
        <SettingsSelectRow
          title={t("agent.cliUnattended.title")}
          description={
            <>
              {t("agent.cliUnattended.desc", { cli: CLI_BIN })}
              {cliProfile !== CLI_PROFILE_DEFAULT && (
                <span className="mt-1 block text-warning">
                  {t("agent.cliUnattended.looserWarning")}
                </span>
              )}
            </>
          }
          value={cliProfile}
          options={[
            { value: "read-only" as RemotePermission, label: t("agent.cliUnattended.readOnly") },
            {
              value: "workspace-write" as RemotePermission,
              label: t("agent.cliUnattended.workspaceWrite"),
            },
            { value: "full" as RemotePermission, label: t("agent.cliUnattended.full") },
          ]}
          disabled={saving}
          onChange={setCliProfile}
        />
      )}
    </>
  );
}
