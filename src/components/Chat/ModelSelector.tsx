import { useCallback, useEffect, useMemo } from "react";
import { resolveThreadModelKey, useModelStore } from "../../stores/modelStore";
import { resolveThreadEffort, threadEffortOverlay } from "../../stores/threadEffort";
import { usePromptCacheTtlStore } from "../../stores/promptCacheTtlStore";
import {
  delistedNoticeKey,
  useThreadDelistedNoticeStore,
} from "../../features/model-delisting/threadDelistedNotice";
import { ModelCascader } from "./ModelCascader";

export { ModelCascader, type ModelCascaderProps } from "./ModelCascader";
export { formatContextWindow } from "./modelSelectorFormatting";

export function ModelSelector({
  compact = false,
  disabled = false,
  threadId = null,
}: {
  compact?: boolean;
  disabled?: boolean;
  /**
   * 目标对话。选择器按该 thread 解析 / 写入模型（`modelByThread`），标签之间互不影响；
   * 缺省（草稿对话）读写「最近使用」默认值。
   */
  threadId?: string | null;
}) {
  const models = useModelStore((s) => s.models);
  const selectedModelKey = useModelStore((s) => resolveThreadModelKey(s, threadId));
  const setThreadModel = useModelStore((s) => s.setThreadModel);
  const selectThreadModelEffort = useModelStore((s) => s.selectThreadModelEffort);
  const globalEffortByModel = useModelStore((s) => s.effortByModel);
  // 对话自己记住的强度（Agent 新建对话在确认卡上选的）叠在展示上，与实际发送一致。
  const threadEffort = useModelStore((s) => resolveThreadEffort(s, threadId, selectedModelKey));
  const effortByModel = useMemo(
    () => threadEffortOverlay(globalEffortByModel, selectedModelKey, threadEffort ?? undefined),
    [globalEffortByModel, selectedModelKey, threadEffort],
  );
  // 用户亲自选了模型：「原模型已下架、已自动改用……」的提示就没用了。
  const handleSelectModel = useCallback(
    (key: string) => {
      useThreadDelistedNoticeStore.getState().dismiss(delistedNoticeKey(threadId));
      setThreadModel(threadId, key);
    },
    [setThreadModel, threadId],
  );
  const handleSelectEffort = useCallback(
    (key: string, effortId: string) => {
      useThreadDelistedNoticeStore.getState().dismiss(delistedNoticeKey(threadId));
      selectThreadModelEffort(threadId, key, effortId);
    },
    [selectThreadModelEffort, threadId],
  );
  const loading = useModelStore((s) => s.loading);
  const loadModels = useModelStore((s) => s.loadModels);
  const promptCacheTtl = usePromptCacheTtlStore((s) => s.value);
  const promptCacheTtlSaving = usePromptCacheTtlStore((s) => s.saving);
  const loadPromptCacheTtl = usePromptCacheTtlStore((s) => s.load);
  const setPromptCacheTtl = usePromptCacheTtlStore((s) => s.setValue);

  useEffect(() => {
    void loadPromptCacheTtl();
  }, [loadPromptCacheTtl]);

  // 模型面板越界到浏览器区域时的让位由 ModelCascader 里的 CascaderShell 统一处理，
  // 这里不再重复挂起（见 shared/ui/overlay/browserAvoidance）。
  return (
    <ModelCascader
      models={models}
      selectedKey={selectedModelKey}
      effortByModel={effortByModel}
      compact={compact}
      disabled={disabled}
      onSelectModel={handleSelectModel}
      onSelectEffort={handleSelectEffort}
      promptCacheTtl={promptCacheTtl}
      promptCacheTtlSaving={promptCacheTtlSaving}
      onSelectPromptCacheTtl={(value) => {
        void setPromptCacheTtl(value).catch(() => undefined);
      }}
      onRefresh={loadModels}
      refreshing={loading}
    />
  );
}
