import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SandboxGcPolicy } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { SettingsNumberRow } from "../settings/ui/SettingsRows";
import { SettingsLoadFailed } from "../settings/ui/SettingsLoadFailed";
import { SETTINGS_SECTION, useSettingsChanged } from "../settings/useSettingsChanged";
import {
  SANDBOX_IDLE_DAYS_MAX,
  SANDBOX_IDLE_DAYS_MIN,
  SANDBOX_REPO_GB_MAX,
  SANDBOX_REPO_GB_UNLIMITED,
} from "./constants";

/**
 * 设置页「沙箱自动回收」：仓库多少天没用就回收它的空闲槽位，以及单个项目的磁盘上限（0 = 不限）。
 * 宿主在启动、切换账号与运行期间（每天最多一次）按这里的设置回收；保存后立即回收一次。
 */
export function SandboxGcPolicyRows({
  onError,
  onCollected,
}: {
  onError: (message: string) => void;
  onCollected: (removed: number) => void;
}) {
  const { t } = useTranslation("settings");
  const [policy, setPolicy] = useState<SandboxGcPolicy | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  // 终端改了回收策略（`subagent_ws`）就重读，与「重试」同一条路。
  useSettingsChanged([SETTINGS_SECTION.SUBAGENT_WS], retry);

  useEffect(() => {
    let alive = true;
    setLoadError(null);
    invokeCmd(CMD.SUBAGENT_SANDBOX_POLICY_GET, {})
      .then((loaded) => alive && setPolicy(loaded))
      .catch((error: unknown) => alive && setLoadError(String(error)));
    return () => {
      alive = false;
    };
  }, [attempt]);

  const save = async (next: SandboxGcPolicy) => {
    const previous = policy;
    setPolicy(next);
    try {
      const result = await invokeCmd(CMD.SUBAGENT_SANDBOX_POLICY_SET, {
        policy: next,
        scopeToken: requireAccountScopeToken(),
      });
      onCollected(result.removed);
    } catch (error) {
      setPolicy(previous);
      onError(t("agent.subagentSandbox.policyFailed", { error: String(error) }));
    }
  };

  if (loadError && !policy) return <SettingsLoadFailed error={loadError} onRetry={retry} />;

  const idleDays = policy?.idleDays ?? SANDBOX_IDLE_DAYS_MIN;
  const repoGb = policy?.maxRepoGb ?? SANDBOX_REPO_GB_UNLIMITED;
  return (
    <>
      <SettingsNumberRow
        title={t("agent.subagentSandbox.idleDays")}
        description={t("agent.subagentSandbox.idleDaysHint")}
        value={idleDays}
        min={SANDBOX_IDLE_DAYS_MIN}
        max={SANDBOX_IDLE_DAYS_MAX}
        disabled={policy === null}
        onCommit={(days) => policy && void save({ ...policy, idleDays: days })}
      />
      <SettingsNumberRow
        title={t("agent.subagentSandbox.repoCap")}
        description={t("agent.subagentSandbox.repoCapHint")}
        value={repoGb}
        min={SANDBOX_REPO_GB_UNLIMITED}
        max={SANDBOX_REPO_GB_MAX}
        disabled={policy === null}
        onCommit={(gb) =>
          policy &&
          void save({ ...policy, maxRepoGb: gb === SANDBOX_REPO_GB_UNLIMITED ? null : gb })
        }
      />
    </>
  );
}
