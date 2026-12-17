import type { AgentFileOutput } from "../../entities/chat/types";
import { isCurrentAccountScopeGeneration } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { sidecarFetch } from "../../platform/sidecar";
import { patchHarnessProjection, projectionFromSnapshot } from "../streamHandlers/streamHarness";
import type { ChatGet, ChatSet } from "./actionTypes";
import { settleStaleTurnInterrupt } from "./staleTurnInterrupt";
import { hydrateThreadUsage, type ActiveHarnessSnapshot } from "./threadActionSupport";

/**
 * 首页消息落定后补齐对话的附属状态：Harness 方案投影、产出文件、用量环、遗留中断。
 * 每步之后都校验账号代际，切号后不再写入旧账号的数据。
 */
export async function hydrateAuxiliaryState(
  set: ChatSet,
  get: ChatGet,
  threadId: string,
  generation: number,
): Promise<void> {
  // 方案卡常在对话开头、不在尾页里，不能以尾页里有没有 plan 段决定是否查询。
  try {
    const active = await sidecarFetch<ActiveHarnessSnapshot | null>(
      `/api/v1/agent/harness/active/${encodeURIComponent(threadId)}`,
    );
    // sidecar 不知道上一轮怎么结束：默认「暂停」（Complex 未完成、等用户回复）；
    // 方案段里落盘的真实中断信号由 patchHarnessProjection 保留（见 harnessStop.ts）。
    const projection = active ? projectionFromSnapshot(active) : null;
    if (!isCurrentAccountScopeGeneration(generation)) return;
    const explicitMode = get().explicitModeByThread[threadId]
      ? get().modeByThread[threadId]
      : undefined;
    if (projection && (!explicitMode || explicitMode === "complex")) {
      const inPage = (get().renderPagesByThread[threadId]?.segments ?? []).some(
        (segment) => segment.segType === "plan",
      );
      // 续跑卡与续跑都要拿到方案段；不在尾页时水合全量历史。
      if (!inPage && projection.resumable) await get().ensureThreadHydrated(threadId);
      if (!isCurrentAccountScopeGeneration(generation)) return;
      set((state) => {
        const renderPage = state.renderPagesByThread[threadId];
        const canonical = state.segmentsByThread[threadId];
        return {
          ...(renderPage
            ? {
                renderPagesByThread: {
                  ...state.renderPagesByThread,
                  [threadId]: {
                    ...renderPage,
                    segments: patchHarnessProjection(renderPage.segments, projection),
                  },
                },
              }
            : {}),
          ...(canonical
            ? {
                segmentsByThread: {
                  ...state.segmentsByThread,
                  [threadId]: patchHarnessProjection(canonical, projection),
                },
              }
            : {}),
          modeByThread: { ...state.modeByThread, [threadId]: "complex" },
        };
      });
    }
  } catch (error) {
    logger.warn("loadActiveHarness failed:", error);
  }

  try {
    const rows = await invokeCmd(CMD.AGENT_OUTPUT_LIST, { threadId });
    if (!isCurrentAccountScopeGeneration(generation)) return;
    if (rows.length > 0) {
      const outputs: AgentFileOutput[] = rows.map((row) => ({
        id: row.id,
        file_name: row.file_name,
        stored_path: row.stored_path,
        file_size: row.file_size,
        mime_type: row.mime_type,
        created_at: row.created_at,
        turnId: row.turn_id,
        title: row.title,
        description: row.description,
        source: row.source,
        primary: row.primary,
      }));
      set((state) => ({
        fileOutputsByThread: { ...state.fileOutputsByThread, [threadId]: outputs },
      }));
    }
  } catch (error) {
    logger.warn("loadFileOutputs failed:", error);
  }
  await hydrateThreadUsage(set, get, threadId, generation);
  await settleStaleTurnInterrupt(set, get, threadId, generation);
}
