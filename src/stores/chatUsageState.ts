/**
 * Chat store 里上下文用量（用量环数据源）的状态形状。
 * 从 `chatState.ts` 按职责拆出，`chatState` 原样 re-export，import 路径不变。
 */

/** 一个用量口径（当前模式分段或 thread 全生命周期）。 */
export interface UsageScope {
  /** 当前窗口累计上下文占用（归一后的 context tokens）。 */
  contextTokens: number;
  /** 本轮实际所用模型的上下文窗口上限（词元）。 */
  contextWindow: number;
  /** 本轮实际所用的真实模型 key。 */
  modelKey: string;
  /** 本窗口累计消耗（所有 LLM 调用 usage 求和，含工具内部 vision 调用）。 */
  cumulativeTokens: number;
  /** Complex 各角色独立调用；不参与 Executor 主占用环百分比。 */
  roleUsage?: Record<string, { contextTokens: number; cumulativeTokens: number; modelKey: string }>;
}

/**
 * 单个 thread 的双口径用量。主环始终读取 `currentSegment`；`lifetime` 保存完整
 * 计费事实，包含旧模式分段和迟到旧流。二者均来自 provider 真实 usage。
 */
export interface ThreadContextUsage {
  /** 当前模式分段 id；旧后端/旧记录使用 `legacy`。 */
  currentSegmentId: string;
  /** 当前分段的 canonical 模式签名。 */
  modeSignature: string;
  /** 当前模式分段，供主环和默认 tooltip 展示。 */
  currentSegment: UsageScope;
  /** thread 全生命周期，历史展开区展示，不得因切换模式清除。 */
  lifetime: UsageScope;
}
