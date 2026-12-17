/**
 * LLM 节点画布配置：模型选择与对话页同源（`ModelCascader` + `modelStore`）。
 */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { LLM_OUTPUT_FORMATS } from "../../../flow/nodes/defs/nodeSpec";
import type { LlmRunnerConfig } from "../../nodeConfigTypes";
import { INPUT_CLASS, LABEL_CLASS } from "../fieldStyles";
import { TaskModelControl } from "./TaskModelControl";
import { TaskThinkingField } from "./TaskThinkingField";
import { TaskVariableRefInput, type TaskVariableContext } from "./TaskVariableRefInput";

export function ConfigFieldsLlm({
  config,
  onChange,
  variableContext,
}: {
  config: Record<string, unknown>;
  onChange: (patch: Record<string, unknown>) => void;
  variableContext: TaskVariableContext;
}) {
  const typedConfig = config as LlmRunnerConfig;
  const { t } = useTranslation("tasks");
  const modelKey =
    typeof typedConfig.model === "string" && typedConfig.model !== "auto" ? typedConfig.model : "";
  const effortId =
    typeof typedConfig.reasoning_effort === "string" ? typedConfig.reasoning_effort : undefined;
  const effortByModel = useMemo(
    () => (effortId ? { [modelKey]: effortId } : {}),
    [effortId, modelKey],
  );

  return (
    <div className="flex flex-col gap-3">
      <div>
        <label className={LABEL_CLASS}>{t("form.llmModel")}</label>
        {/* 不露缓存有效期：这个节点每次都是一次性无状态调用，没有可复用的前缀。 */}
        <TaskModelControl
          selectedKey={modelKey}
          effortByModel={effortByModel}
          onSelectModel={(key) => onChange({ model: key })}
          onSelectEffort={(key, effort) => onChange({ model: key, reasoning_effort: effort })}
        />
      </div>
      <TaskThinkingField
        value={typedConfig.thinking}
        onChange={(thinking) => onChange({ thinking })}
      />
      <div>
        <label className={LABEL_CLASS}>{t("form.llmPrompt")}</label>
        <TaskVariableRefInput
          value={String(typedConfig.prompt ?? "")}
          onChange={(prompt) => onChange({ prompt })}
          variableContext={variableContext}
          multiline
          rows={5}
          className="resize-y"
        />
      </div>
      <div>
        <label className={LABEL_CLASS}>{t("form.llmSystemPrompt")}</label>
        <TaskVariableRefInput
          value={String(typedConfig.system_prompt ?? "")}
          onChange={(system_prompt) => onChange({ system_prompt })}
          variableContext={variableContext}
          multiline
          rows={3}
          className="resize-y"
        />
      </div>
      <div>
        <label className={LABEL_CLASS}>{t("form.llmOutputFormat")}</label>
        <select
          value={String(typedConfig.output_format ?? "text")}
          onChange={(e) => onChange({ output_format: e.target.value })}
          className={INPUT_CLASS}
        >
          {LLM_OUTPUT_FORMATS.map((format) => (
            <option key={format} value={format}>
              {t(format === "text" ? "form.llmOutputText" : "form.llmOutputStructured")}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
