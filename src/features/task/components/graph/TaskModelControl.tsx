/**
 * 任务侧的模型控件：把对话页那套完整能力一次接好，供各处复用。
 *
 * `ModelCascader` 是纯展示件，它有几项能力靠外面喂 props 才活：不传 `onRefresh`，面板里
 * 那个「刷新模型」按钮会渲染成永久禁用的死控件；不传缓存有效期，那一段整个不出现。对话页
 * 在 `ModelSelector` 里喂齐了，任务侧三处（agent 节点、llm 节点、Task Builder）各自只喂了
 * 一半——同一个面板在任务里因此少一半能力。把喂 props 收成一处，之后再接入口不会漏。
 *
 * 模型清单读全局 `modelStore`（清单是机器级的，不属于某个节点），但**选中的模型与思考档位
 * 记在调用方自己那里**：节点的选择要跟着 `definition.json` 走——任务是定时无人值守跑的，
 * 行为不能随某个全局选择漂移。
 */
import { useEffect } from "react";
import { ModelCascader } from "../../../../components/Chat/ModelSelector";
import { useModelStore } from "../../../../stores/modelStore";
import { usePromptCacheTtlStore } from "../../../../stores/promptCacheTtlStore";

/** 只有两种落位：节点配置表单里的整行字段，或对话输入框里的那颗胶囊。 */
const PRESETS = {
  field: {
    triggerVariant: "field",
    triggerClassName: "w-full justify-between",
    placement: "down",
    compact: false,
  },
  composer: {
    triggerVariant: "pill",
    triggerClassName: undefined,
    placement: "up",
    compact: true,
  },
} as const;

export function TaskModelControl({
  variant = "field",
  selectedKey,
  effortByModel,
  promptCache = false,
  onSelectModel,
  onSelectEffort,
}: {
  variant?: keyof typeof PRESETS;
  selectedKey: string;
  effortByModel?: Record<string, string>;
  /**
   * 是否露出 Claude 缓存有效期。
   *
   * 它是**全局设置**（sidecar 在发往上游的每次调用上注入），所以只对经 sidecar 的链路有
   * 意义。纯 llm 节点每次都是一次性无状态调用，没有跨轮复用的缓存前缀——那里摆这个开关是
   * 个假控件，故默认关。
   */
  promptCache?: boolean;
  onSelectModel: (key: string) => void;
  onSelectEffort?: (key: string, effortId: string) => void;
}) {
  const preset = PRESETS[variant];
  const models = useModelStore((state) => state.models);
  const loading = useModelStore((state) => state.loading);
  const loadModels = useModelStore((state) => state.loadModels);
  const promptCacheTtl = usePromptCacheTtlStore((state) => state.value);
  const promptCacheTtlSaving = usePromptCacheTtlStore((state) => state.saving);
  const loadPromptCacheTtl = usePromptCacheTtlStore((state) => state.load);
  const setPromptCacheTtl = usePromptCacheTtlStore((state) => state.setValue);

  // 清单尚未加载时才去拉；`models` 是整机共享的，避免画布上多个节点重复请求。
  useEffect(() => {
    if (models.length === 0) void loadModels();
  }, [loadModels, models.length]);

  useEffect(() => {
    if (promptCache) void loadPromptCacheTtl();
  }, [promptCache, loadPromptCacheTtl]);

  return (
    <ModelCascader
      models={models}
      selectedKey={selectedKey}
      effortByModel={effortByModel}
      compact={preset.compact}
      placement={preset.placement}
      panelAlign="left"
      triggerVariant={preset.triggerVariant}
      triggerClassName={preset.triggerClassName}
      onSelectModel={onSelectModel}
      onSelectEffort={onSelectEffort}
      onRefresh={loadModels}
      refreshing={loading}
      promptCacheTtl={promptCache ? promptCacheTtl : undefined}
      promptCacheTtlSaving={promptCacheTtlSaving}
      onSelectPromptCacheTtl={
        promptCache ? (value) => void setPromptCacheTtl(value).catch(() => undefined) : undefined
      }
    />
  );
}
