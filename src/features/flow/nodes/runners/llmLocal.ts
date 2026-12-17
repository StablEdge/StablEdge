/**
 * StablEdge Me 下 Flow LLM 节点的推理（第二段对齐稿 v0.1 B 类 D6）：没有 DAB，改调 sidecar
 * `/api/v1/agent/flow-llm/generate`（`python/app/api/agent/flow_llm_routes.py`），由 sidecar 经本地核心推理。
 *
 * 请求体与团队版流式接口同形；sidecar 一次回整段正文，这里整段交给 `onDelta`。宿主代发的请求不能中途断开，
 * 所以取消 / 超时时立刻按 `signal` 的原因结束本次调用，迟到的结果丢掉。
 */
import { createDabErrorDetail, DabHttpError } from "../../../../entities/errors";
import { SidecarHttpError, sidecarPostJson } from "../../../../platform/sidecar";
import type { LlmStreamHooks } from "./llmHooks";

export const FLOW_LLM_LOCAL_PATH = "/api/v1/agent/flow-llm/generate";

interface FlowLlmLocalResponse {
  content?: string;
  stop_reason?: string | null;
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Aborted", "AbortError");
}

function untilAborted(signal: AbortSignal | undefined): Promise<never> | null {
  if (!signal) return null;
  return new Promise<never>((_, reject) => {
    if (signal.aborted) reject(abortReason(signal));
    else signal.addEventListener("abort", () => reject(abortReason(signal)), { once: true });
  });
}

function toDabError(error: unknown): unknown {
  if (!(error instanceof SidecarHttpError)) return error;
  return new DabHttpError(error.status, createDabErrorDetail(error.code ?? "", error.detail));
}

export async function generateLlmLocal(
  body: Record<string, unknown>,
  hooks: LlmStreamHooks,
): Promise<void> {
  const call = sidecarPostJson<FlowLlmLocalResponse>(FLOW_LLM_LOCAL_PATH, body);
  const aborted = untilAborted(hooks.signal);
  let data: FlowLlmLocalResponse;
  try {
    data = await (aborted ? Promise.race([call, aborted]) : call);
  } catch (error) {
    throw toDabError(error);
  }
  if (data.content) hooks.onDelta(data.content);
}
