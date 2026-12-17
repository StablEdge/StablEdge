/**
 * `usage` 事件：维护用量环的双口径（当前分段 / 全生命周期），从 `streamMisc` 按职责拆出。
 *
 * 分段归属：
 * - 帧的 `usage_segment_id` 与当前分段一致时更新当前分段；不一致的迟到帧只进 lifetime。
 * - 本对话**正在跑的那条流**带来的分段 id 是权威的：宿主在发送时选定分段（模式签名变了、
 *   老对话没有分段时会另开一段），前端并不知道。不认它的话，这条对话之后的每一帧都只进
 *   lifetime，面板会一直停在旧分段的模型和窗口上（0052）。所以活跃流的新分段直接接管。
 */
import type { ChatState, UsageScope } from "../chatState";
import { emptyUsageScope, LEGACY_USAGE_SEGMENT_ID } from "../chatActions/threadActionSupport";
import type { StreamContext } from "./streamSegments";

interface UsageEvent {
  contextTokens: number;
  contextWindow: number;
  modelKey: string;
  role: string;
  callTokens: number;
}

function updateUsageScope(previous: UsageScope, event: UsageEvent): UsageScope {
  const { contextTokens, contextWindow, modelKey, role, callTokens } = event;
  const isExecutorRole = !role || role === "agent" || role === "agent/executor";
  // 占用是当前窗口快照，不是分段峰值。主对话（agent / executor）每次带回
  // context_tokens 都以最新值为准：压缩后会下降，口径修正（例如 cache 不再
  // 双计）后也会下降。Math.max 会把环钉在旧峰值上，而 roleUsage.agent 仍按
  // 最新值更新，tooltip 上下两行就会对不上。vision / 辅助角色不带主窗口占用
  // （context_tokens=0 或非 executor role），不会压低读数。
  const nextContextTokens =
    isExecutorRole && contextTokens > 0 ? contextTokens : previous.contextTokens;
  const roleUsage =
    role && (contextTokens > 0 || callTokens > 0)
      ? {
          ...(previous.roleUsage ?? {}),
          [role]: {
            contextTokens: contextTokens || previous.roleUsage?.[role]?.contextTokens || 0,
            cumulativeTokens: (previous.roleUsage?.[role]?.cumulativeTokens ?? 0) + callTokens,
            modelKey: modelKey || previous.roleUsage?.[role]?.modelKey || "",
          },
        }
      : previous.roleUsage;
  return {
    contextTokens: nextContextTokens,
    contextWindow:
      isExecutorRole && contextWindow > 0 ? contextWindow : previous.contextWindow || 0,
    modelKey:
      isExecutorRole && contextTokens > 0 ? modelKey || previous.modelKey : previous.modelKey,
    cumulativeTokens: previous.cumulativeTokens + callTokens,
    ...(roleUsage ? { roleUsage } : {}),
  };
}

/** 帧来自本对话当前登记的流（不是已结束 / 被替换的旧流）。 */
function fromActiveStream(s: ChatState, ctx: StreamContext): boolean {
  return Boolean(ctx.streamId) && s.streamingByThread?.[ctx.threadId]?.streamId === ctx.streamId;
}

export function handleUsage(evt: Record<string, unknown>, ctx: StreamContext) {
  const { threadId: tid } = ctx;
  const contextTokens = Number(evt.context_tokens) || 0;
  const contextWindow = Number(evt.context_window) || 0;
  const modelKey = (evt.model_key as string) || "";
  const role = typeof evt.role === "string" ? evt.role : "";
  // call_tokens：本次 LLM 调用的真实消耗（含工具内部 vision 调用），按窗口
  // 累加成「累计消耗」。vision 事件只带 call_tokens，不带 context_tokens
  // （独立一次性上下文，不占主对话窗口），此时占用读数保持不变。
  const callTokens = Number(evt.call_tokens) || 0;
  if (contextTokens <= 0 && callTokens <= 0) return;
  ctx.set((s: ChatState) => {
    const previous = s.contextUsageByThread[tid];
    const thread = (s.threads ?? []).find((item) => item.id === tid);
    const rawSegmentId =
      typeof evt.usage_segment_id === "string" ? evt.usage_segment_id.trim() : "";
    const knownSegmentId = previous?.currentSegmentId || thread?.usageSegmentId || "";
    // 活跃流带来的新分段由宿主选定，直接接管；旧流的迟到帧仍按下面的规则只进 lifetime。
    const adopted =
      Boolean(rawSegmentId) && rawSegmentId !== knownSegmentId && fromActiveStream(s, ctx);
    const expectedSegmentId = adopted
      ? rawSegmentId
      : knownSegmentId || rawSegmentId || LEGACY_USAGE_SEGMENT_ID;
    // 无 segment 的旧帧只在 legacy 口径下兼容为当前帧；一旦已知新分段，无法
    // 归属的迟到帧仅进入 lifetime，避免污染刚切换的 Lite 当前段。
    const updatesCurrent = rawSegmentId
      ? rawSegmentId === expectedSegmentId
      : expectedSegmentId === LEGACY_USAGE_SEGMENT_ID;
    const eventModeSignature = typeof evt.mode_signature === "string" ? evt.mode_signature : "";
    const modeSignature = updatesCurrent
      ? eventModeSignature || previous?.modeSignature || thread?.modeSignature || ""
      : previous?.modeSignature || thread?.modeSignature || "";
    const currentBase = adopted
      ? emptyUsageScope()
      : (previous?.currentSegment ?? emptyUsageScope());
    const event = { contextTokens, contextWindow, modelKey, role, callTokens };
    return {
      contextUsageByThread: {
        ...s.contextUsageByThread,
        [tid]: {
          currentSegmentId: expectedSegmentId,
          modeSignature,
          currentSegment: updatesCurrent ? updateUsageScope(currentBase, event) : currentBase,
          lifetime: updateUsageScope(previous?.lifetime ?? emptyUsageScope(), event),
        },
      },
    };
  });
}
