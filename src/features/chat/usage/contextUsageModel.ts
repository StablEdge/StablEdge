/**
 * 上下文用量的「模型与分母」唯一口径：输入框用量环、详情面板与手机端随行摘要共用。
 *
 * 跟随**对话当前选择的模型**（`resolveThreadModelKey`，手动切换、采纳兜底模型、切对话、
 * 新建对话都写在 `modelStore` 里），而不是上一次 usage 事件里的模型：占用（分子）是这条
 * 对话现有上下文的大小，下一轮会原样带给当前选择的模型，所以分母应是它的窗口。
 * 上一次 usage 的窗口只在它就是当前模型时采用（provider 实测口径）；对话还没选模型
 * （目录未就绪）时退回 usage 自己的模型。
 */
import type { ThreadContextUsage, UsageScope } from "../../../stores/chatState";
import { getRingContextWindow, type ChatModel } from "../../../stores/modelStore";

export interface UsageModel {
  /** 生效的模型 key：对话当前选择，未选时退回上次 usage 的模型。 */
  modelKey: string;
  /** 展示名：目录里的 displayName，查不到时用 key。 */
  modelName: string;
  /** 用量环 / 面板的分母。 */
  contextWindow: number;
}

/** 分子：主角色（Lite 是 agent，Complex 是 agent/executor）的最新占用；新/空对话按 0。 */
export function primaryContextTokens(usage: ThreadContextUsage | undefined): number {
  const current = usage?.currentSegment;
  const roleUsage = current?.roleUsage;
  const primary =
    usage?.modeSignature === "agent:lite"
      ? roleUsage?.agent?.contextTokens || roleUsage?.["agent/executor"]?.contextTokens || 0
      : roleUsage?.["agent/executor"]?.contextTokens || roleUsage?.agent?.contextTokens || 0;
  return primary > 0 ? primary : (current?.contextTokens ?? 0);
}

export function resolveUsageModel(
  models: ChatModel[],
  threadModelKey: string,
  current: UsageScope | undefined,
): UsageModel {
  const modelKey = threadModelKey || current?.modelKey || "";
  const model = modelKey ? models.find((candidate) => candidate.key === modelKey) : undefined;
  const usageWindow = current && current.contextWindow > 0 ? current.contextWindow : 0;
  const catalogWindow =
    model?.contextWindowTokens && model.contextWindowTokens > 0 ? model.contextWindowTokens : 0;
  const measuredForModel = usageWindow > 0 && (!threadModelKey || current?.modelKey === modelKey);
  const contextWindow = measuredForModel
    ? usageWindow
    : catalogWindow || usageWindow || getRingContextWindow(models, modelKey);
  return { modelKey, modelName: model?.displayName || modelKey, contextWindow };
}
