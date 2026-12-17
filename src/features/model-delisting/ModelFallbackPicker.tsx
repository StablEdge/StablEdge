import { useTranslation } from "react-i18next";
import { ModelCascader } from "../../components/Chat/ModelCascader";
import { isAutoModelKey } from "../../stores/modelCatalog";
import { fallbackCandidates } from "../../stores/modelFallbackOrder";
import { resolveThreadModelKey, useModelStore } from "../../stores/modelStore";

/** 错误条上最多直接列几个候选按钮；其余从选择器里挑。 */
export const MODEL_FALLBACK_PICKER_MAX_BUTTONS = 3;

/**
 * 错误条「换个模型」区（`pick_model` 动作，0.4.6-2）：按统一回退顺序（后继 → 同名 →
 * 对话兜底模型 → 兜底链，见 `modelFallbackOrder`）给出几个候选按钮，另附一个模型选择器。
 * 候选去掉对话当前模型与这一轮已经试过的模型（`excludeKeys`）。选中后改这条对话的模型，
 * 并由调用方关掉错误条。
 */
export function ModelFallbackPicker({
  threadId,
  excludeKeys = [],
  onPicked,
}: {
  threadId: string;
  excludeKeys?: readonly string[];
  onPicked: () => void;
}) {
  const { t } = useTranslation("chat");
  const models = useModelStore((s) => s.models);
  const successors = useModelStore((s) => s.modelSuccessors);
  const agentSlot = useModelStore((s) => s.assignments.agent);
  const fallbackChain = useModelStore((s) => s.fallbackModels);
  const threadModel = useModelStore((s) => resolveThreadModelKey(s, threadId));
  const setThreadModel = useModelStore((s) => s.setThreadModel);
  if (models.length === 0) return null;
  const excluded = new Set(excludeKeys);
  const candidates = fallbackCandidates(threadModel, {
    models,
    successors,
    agentSlot,
    fallbackChain,
  })
    .filter((key) => !excluded.has(key))
    .slice(0, MODEL_FALLBACK_PICKER_MAX_BUTTONS);
  const pick = (key: string) => {
    if (!key || isAutoModelKey(key)) return;
    setThreadModel(threadId, key);
    onPicked();
  };
  const nameOf = (key: string) => models.find((model) => model.key === key)?.displayName || key;
  return (
    <div
      className="flex w-full flex-wrap items-center gap-2 px-3 text-caption text-fg-muted"
      data-testid="model-fallback-picker"
    >
      <span className="shrink-0">{t("model.fallbackPicker.label")}</span>
      {candidates.map((key) => (
        <button
          key={key}
          type="button"
          data-testid="model-fallback-candidate"
          className="shrink-0 rounded text-info hover:underline"
          onClick={() => pick(key)}
        >
          {t("model.fallbackPicker.useModel", { model: nameOf(key) })}
        </button>
      ))}
      <div className="w-48 shrink-0">
        <ModelCascader
          models={models}
          selectedKey=""
          placement="up"
          triggerVariant="field"
          onSelectModel={pick}
        />
      </div>
    </div>
  );
}
