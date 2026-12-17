/**
 * agent 节点的画布配置表单（config 直读直写，展示组件只收 props，F3）。
 *
 * full 权限档展示与快速表单一致的风险提示（设计 §9.2）。模型选择与对话页同源
 * （`ModelCascader`）；工具白名单从清单里勾（`AllowedToolsField`）。
 */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  AGENT_DEFAULT_TIMEOUT_SECS,
  UNATTENDED_PROFILES,
  UNATTENDED_PROFILE_LABEL_KEYS,
} from "../../constants";
import type { AgentRunnerConfig } from "../../nodeConfigTypes";
import { INPUT_CLASS, LABEL_CLASS } from "../fieldStyles";
import { AllowedToolsField } from "./AllowedToolsField";
import { TaskModelControl } from "./TaskModelControl";
import { TaskThinkingField } from "./TaskThinkingField";

export function ConfigFieldsAgent({
  config,
  onChange,
}: {
  config: Record<string, unknown>;
  onChange: (patch: Record<string, unknown>) => void;
}) {
  const typedConfig = config as AgentRunnerConfig;
  const { t } = useTranslation("tasks");
  const modelKey =
    typeof typedConfig.modelKey === "string" && typedConfig.modelKey !== "auto"
      ? typedConfig.modelKey
      : "";
  const effortId =
    typeof typedConfig.reasoningEffort === "string" ? typedConfig.reasoningEffort : undefined;
  const effortByModel = useMemo(
    () => (effortId ? { [modelKey]: effortId } : {}),
    [effortId, modelKey],
  );
  return (
    <div className="flex flex-col gap-3">
      <div>
        <label className={LABEL_CLASS}>{t("form.prompt")}</label>
        <textarea
          value={String(typedConfig.prompt ?? "")}
          onChange={(e) => onChange({ prompt: e.target.value })}
          rows={6}
          placeholder={t("form.promptPlaceholder")}
          className={`${INPUT_CLASS} resize-y`}
        />
      </div>
      <div>
        <label className={LABEL_CLASS}>{t("form.modelKey")}</label>
        {/* 这个节点跑在 sidecar 上，所以缓存有效期对它有效，露出来。它是全局设置，下面那行
            必须说清楚——不然在节点表单里看到一个开关，谁都会以为改的是这个节点。 */}
        <TaskModelControl
          selectedKey={modelKey}
          effortByModel={effortByModel}
          promptCache
          onSelectModel={(key) => onChange({ modelKey: key || null })}
          onSelectEffort={(key, effort) =>
            onChange({
              modelKey: key || null,
              reasoningEffort: effort,
            })
          }
        />
        <p className="mt-1 text-micro text-fg-subtle">{t("form.modelCacheGlobalHint")}</p>
      </div>
      <TaskThinkingField
        value={typedConfig.thinking}
        onChange={(thinking) => onChange({ thinking })}
      />
      <div>
        <label className={LABEL_CLASS}>{t("form.profile")}</label>
        <select
          value={String(typedConfig.unattendedProfile ?? "read-only")}
          onChange={(e) => onChange({ unattendedProfile: e.target.value })}
          className={INPUT_CLASS}
        >
          {UNATTENDED_PROFILES.map((profile) => (
            <option key={profile} value={profile}>
              {t(UNATTENDED_PROFILE_LABEL_KEYS[profile])}
            </option>
          ))}
        </select>
        {typedConfig.unattendedProfile === "full" && (
          <p className="mt-1 text-micro text-warning">{t("form.profileFullWarn")}</p>
        )}
      </div>
      <AllowedToolsField
        selected={Array.isArray(typedConfig.allowedTools) ? typedConfig.allowedTools : []}
        profile={String(typedConfig.unattendedProfile ?? "read-only")}
        onChange={(allowedTools) => onChange({ allowedTools })}
      />
      <div>
        <label className={LABEL_CLASS}>{t("form.timeout")}</label>
        <input
          type="number"
          min={1}
          value={typedConfig.timeoutSecs == null ? "" : String(typedConfig.timeoutSecs)}
          onChange={(e) =>
            onChange({ timeoutSecs: e.target.value === "" ? null : Number(e.target.value) })
          }
          placeholder={t("form.timeoutPlaceholder", { seconds: AGENT_DEFAULT_TIMEOUT_SECS })}
          className={INPUT_CLASS}
        />
      </div>
    </div>
  );
}
