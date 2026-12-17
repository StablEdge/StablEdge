/**
 * 所有 Agent 发流的唯一入口。
 *
 * # 为什么必须收敛到一处
 *
 * 起一条流会在 Sidecar 侧展开成一整串 DAB 请求（ReAct 每一轮、compact、plan、生成标
 * 题……），它们各自向宿主申请凭据租约。真正的鉴权门禁在那里，不在这里。
 *
 * 这个门面解决的是另一件事：**在建流之前**就把"会话已经不可用"暴露出来。少了它，
 * 一个 refresh token 已被服务端拒绝的用户点发送，会先看到消息气泡和转圈，几秒后才收
 * 到一个语焉不详的流内错误；有了它，用户立刻看到需要重新登录，且不会留下半条流。
 *
 * 单点消费由 `scripts/check-structure.ts` 的 `command-facade-bypassed` 规则强制：本文件
 * 之外出现 `CMD.AGENT_SEND_MESSAGE` 即 CI 硬失败。靠约定守不住——绕过它的代价是一次
 * 难以复现的流内 401，而不是编译错误。
 */

import { CMD, type ContractArgs } from "../../platform/commands";
import { BUILD_CAPS } from "../../platform/buildFlavor";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { isQuotaLedgerBusyError } from "../../platform/quotaErrorCodes";
import { ensureHostToken } from "../auth/hostCredentials";

/** 字段集合即生成的 `SendMessageRequest`（定时轮的 `schedule_run_id` 也在其中）。 */
export type AgentStreamRequest = ContractArgs<typeof CMD.AGENT_SEND_MESSAGE>["request"];

/**
 * 建流前要求的最小剩余 TTL。
 *
 * 取值只影响"宿主是否顺手提前续一次"，不影响正确性：流中途过期由 Sidecar 每轮重新
 * 申请租约兜住。给 120 秒是为了让绝大多数首轮请求不必等一次同步刷新。
 */
const MINIMUM_TTL_SECONDS = 120;

/**
 * 宿主登记本轮额度账本撞锁（`QUOTA_LEDGER_BUSY`）后自动重发前的等待。宿主那边已经等满锁超时并退避重试
 * 过，这里只留一点间隔让占锁的写入收尾；只重发一次，再失败就报给用户。
 */
export const QUOTA_LEDGER_BUSY_RETRY_DELAY_MS = 1_000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 起一条 Agent 流。
 *
 * 凭据前置检查失败会抛出宿主的结构化错误，此时流不会建立——调用方应当把它当作发送
 * 失败处理，而不是当作流内错误。
 *
 * 不经 DAB 的形态（个人版：本地模型核心，没有登录会话）不做这一步：那里的推理不用租约，去要凭据只会
 * 得到 `CREDENTIAL_NOT_AUTHENTICATED`，把每条消息挡在建流之前（P-006，与宿主 `ensure_credentials_available` 同一判断）。
 */
export async function startAgentStream(request: AgentStreamRequest): Promise<void> {
  if (BUILD_CAPS.DAB_GATEWAY) await ensureHostToken({ minimumTtlSeconds: MINIMUM_TTL_SECONDS });
  logger.info(
    `[api:dev] agent start stream thread=${request.thread_id} stream=${request.stream_id} model=${request.model_key ?? "-"}`,
  );
  try {
    await invokeCmd(CMD.AGENT_SEND_MESSAGE, { request });
  } catch (error) {
    // 账本撞锁时宿主没有登记本轮、没有发出，整体重发是安全的；其他错误原样交还调用方。
    if (!isQuotaLedgerBusyError(error)) throw error;
    logger.warn(
      `[api:dev] agent quota ledger busy, retrying once thread=${request.thread_id} stream=${request.stream_id}`,
    );
    await delay(QUOTA_LEDGER_BUSY_RETRY_DELAY_MS);
    await invokeCmd(CMD.AGENT_SEND_MESSAGE, { request });
  }
}
