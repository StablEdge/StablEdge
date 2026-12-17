/**
 * LLM 节点的流式请求（从 `llm.ts` 拆出）：调 desktopAgentBackend
 * `/api/v1/desktop/llm/chat/stream`（model-hub 网关），把运行时的 `signal` 交给 fetch，
 * 超时 / 取消时连接真的断开，而不是后台继续跑到服务端自己超时。
 *
 * 错误帧的 code / HTTP 状态 / 超时层级 / 上限 / 已运行时长原样写日志；服务端某层超时
 * 转成带层级的 `NodeRuntimeTimeoutError`，其余抛 `DabHttpError`。
 *
 * StablEdge Me（`BUILD_CAPS.LOCAL_MODEL_CORE`）下改走 `llmLocal.ts`。
 */
import { tTasks } from "../../../../i18n/t";
import { apiClient } from "../../../../api/client";
import { BUILD_CAPS } from "../../../../platform/buildFlavor";
import { useEnterpriseEntitlementStore } from "../../../../stores/enterpriseEntitlementStore";
import { parseQuotaSnapshot } from "../../../../entities/quota/desktopEntitlement";
import {
  createDabErrorDetail,
  DAB_ERROR_CODE,
  DabHttpError,
  parseDabDetailEnvelope,
  parseDabSseError,
} from "../../../../entities/errors";
import {
  formatNodeErrorFrame,
  readNodeErrorFrame,
  serverTimeoutOf,
} from "../../../graph-nodes/runtime/nodeFailure";
import type { LlmStreamHooks } from "./llmHooks";

export type { LlmStreamHooks } from "./llmHooks";

const LLM_STREAM_PATH = "/api/v1/desktop/llm/chat/stream";
const SSE_DATA_PREFIX = "data:";
const SSE_DONE_SENTINEL = "[DONE]";
/** 流里的错误帧没带状态时按 200（连接本身是成功的）。 */
const STREAM_ERROR_STATUS_FALLBACK = 200;

/** 流开始时的额度作用域（账号:企业）。 */
type QuotaScope = string | null;

/** 作用域未变时才返回 store：换账号后这条流迟到的帧不写当前账号的额度（Q461）。 */
function quotaStoreFor(scope: QuotaScope) {
  const store = useEnterpriseEntitlementStore.getState();
  return store.scopeKey === scope ? store : null;
}

function applyQuotaFromDetail(
  code: string,
  detail: ReturnType<typeof createDabErrorDetail>,
  scope: QuotaScope,
) {
  const store = quotaStoreFor(scope);
  if (!store) return;
  if (code === DAB_ERROR_CODE.USAGE_ACCOUNTING_UNAVAILABLE) {
    store.markAccountingPending(detail.settlementEventUuid);
  } else if (code === DAB_ERROR_CODE.QUOTA_EXHAUSTED) {
    store.markQuotaExhausted(detail.quota);
  } else if (detail.quota) {
    store.applyQuota(detail.quota);
  }
}

async function rejectHttpError(resp: Response, scope: QuotaScope): Promise<never> {
  let body: unknown = null;
  try {
    body = JSON.parse(await resp.text());
  } catch {
    /* keep raw */
  }
  const parsed = parseDabDetailEnvelope(body);
  if (parsed) applyQuotaFromDetail(parsed.code, parsed, scope);
  throw new DabHttpError(
    resp.status,
    parsed ?? createDabErrorDetail("", `HTTP ${resp.status}`, { retryable: false }),
  );
}

/** 处理一帧：正文交给 `onDelta`，额度快照落 store，除计费未落账外的错误帧直接抛出。 */
function handleFrame(evt: Record<string, unknown>, hooks: LlmStreamHooks, scope: QuotaScope): void {
  const evtType = evt.type as string;
  if (evtType === "delta" && typeof evt.delta === "string") {
    hooks.onDelta(evt.delta);
  } else if (evtType === "done") {
    const quota = parseQuotaSnapshot(evt.quota);
    if (quota) quotaStoreFor(scope)?.applyQuota(quota);
  } else if (evtType === "error") {
    const detail =
      parseDabSseError(evt) ?? createDabErrorDetail("", "stream failed", { retryable: false });
    applyQuotaFromDetail(detail.code, detail, scope);
    // DAB 在输出自然收尾后用该错误帧代替 done：内容完整，只是用量未同步落账
    // （已进 outbox 后台补投）。计费不阻塞服务，不让 Flow 节点因计费抖动失败。
    if (detail.code === DAB_ERROR_CODE.USAGE_ACCOUNTING_UNAVAILABLE) return;
    const frame = readNodeErrorFrame(evt);
    hooks.log("error", tTasks("runner.llmStreamError", { detail: formatNodeErrorFrame(frame) }));
    throw (
      serverTimeoutOf(frame) ??
      new DabHttpError(Number(evt.status) || STREAM_ERROR_STATUS_FALLBACK, detail)
    );
  }
}

export async function streamLlmChat(
  body: Record<string, unknown>,
  hooks: LlmStreamHooks,
): Promise<void> {
  if (BUILD_CAPS.LOCAL_MODEL_CORE) {
    // Me 没有 DAB：经 sidecar 走本地核心（见 llmLocal.ts）；延迟导入，团队版打包时被摇掉。
    const { generateLlmLocal } = await import("./llmLocal");
    return generateLlmLocal(body, hooks);
  }
  const scope = useEnterpriseEntitlementStore.getState().scopeKey;
  await apiClient.ensureFreshToken();
  const resp = await apiClient.streamPostAgent(LLM_STREAM_PATH, body, hooks.signal);
  if (!resp.ok) await rejectHttpError(resp, scope);

  const reader = resp.body?.getReader();
  if (!reader) throw new Error(tTasks("runner.llmNoStream"));

  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith(SSE_DATA_PREFIX)) continue;
      const dataStr = trimmed.slice(SSE_DATA_PREFIX.length).trim();
      if (!dataStr || dataStr === SSE_DONE_SENTINEL) continue;
      let evt: Record<string, unknown>;
      try {
        evt = JSON.parse(dataStr);
      } catch {
        continue;
      }
      handleFrame(evt, hooks, scope);
    }
  }
}
