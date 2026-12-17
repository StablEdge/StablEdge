/**
 * `conversation.resume` / `conversation.abandon`（docs/手机随行配对方案.md §6.16）。
 *
 * 与桌面三处入口走同一条路：Complex 恢复卡「继续」（`harnessResume`）、模型失败恢复卡（`resume: true`）、
 * 以及普通对话中断后发一条「继续」（宿主随请求下发上一轮的中断记录）。放弃只对 Complex 计划有意义。
 */
import type { MobileAck } from "../../api/mobile";
import { useChatStore } from "../../stores/chatStore";
import { ACK, fail, str, type Body } from "./bridgeAck";
import { sendTurn } from "./bridgeSend";
import { findThread, isBusy, resumableFor, segmentsOf } from "./bridgeView";
import { failureModelKey, harnessPlanOf, modelFailureOf, type MobileResumable } from "./resumable";

/** 普通对话续跑时发出的正文（与用户在桌面上自己打「继续」一样）。 */
export const AGENT_CONTINUE_TEXT = "继续";

async function prepare(body: Body): Promise<MobileAck | string> {
  const threadId = str(body.conversation_id);
  if (!findThread(threadId)) return fail(ACK.NOT_FOUND);
  if (isBusy(threadId)) return fail(ACK.BUSY, "conversation is still answering");
  // 没打开过的对话先水合：Complex 计划的运行态要从 sidecar 取回（threadLoadAction）。
  await useChatStore.getState().ensureThreadHydrated(threadId);
  return threadId;
}

function sendResume(threadId: string, kind: MobileResumable["kind"]): Promise<boolean> {
  const segments = segmentsOf(threadId);
  if (kind === "harness") {
    const harnessResume = harnessPlanOf(segments)?.harnessResume;
    return sendTurn(threadId, "", { resume: { chatMode: "complex", harnessResume } });
  }
  if (kind === "model_failure") {
    const failure = modelFailureOf(segments);
    const modelKey = (failure && failureModelKey(failure)) || undefined;
    return sendTurn(threadId, "", { resume: { resume: true, modelKey } });
  }
  return sendTurn(threadId, AGENT_CONTINUE_TEXT);
}

export async function handleResume(body: Body): Promise<MobileAck> {
  const threadId = await prepare(body);
  if (typeof threadId !== "string") return threadId;
  const resumable = resumableFor(threadId);
  if (!resumable) return fail(ACK.REJECTED, "nothing to resume");
  const ok = await sendResume(threadId, resumable.kind);
  return ok
    ? { ok: true, body: { conversation_id: threadId } }
    : fail(ACK.REJECTED, "desktop did not resume it");
}

export async function handleAbandon(body: Body): Promise<MobileAck> {
  const threadId = await prepare(body);
  if (typeof threadId !== "string") return threadId;
  const plan = harnessPlanOf(segmentsOf(threadId));
  if (!plan) return fail(ACK.REJECTED, "no interrupted complex plan");
  try {
    await useChatStore.getState().abandonHarness(threadId, plan);
  } catch (error) {
    return fail(ACK.REJECTED, error instanceof Error ? error.message : "could not abandon it");
  }
  return { ok: true, body: { conversation_id: threadId } };
}
