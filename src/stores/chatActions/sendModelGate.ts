/**
 * 发送前的模型授权闸门。
 *
 * 模型目录（`modelStore.models`）不持久化：冷启动时为空、`catalogStatus` 为 idle，宿主一两秒后
 * 才就绪。启动补投的系统轮（来信、子代理唤醒、问题回答回传）和用户手动发送都可能早于目录
 * 就绪，这时先刷新目录（带超时）再判断授权，不把「目录还没到」误报成 MODEL_NOT_FOUND：
 * - 用户手动发送：目录不是已就绪（ready / empty）都先刷新一次；
 * - 系统轮：同样等，但目录已是 unavailable 时的刷新按 `MODEL_CATALOG_SYSTEM_REFRESH_INTERVAL_MS`
 *   节流（启动期多条对话的投递循环会反复重投，不能每次都打一遍目录接口）。
 * 等完仍不可用（超时 / unavailable）时：用户发送报「模型目录暂不可用」（MODEL_POLICY_UNAVAILABLE，
 * 可重试）；系统轮带 `SEND_REJECT_REASON.MODEL_CATALOG_PENDING` 软拒绝、不写错误通知（启动期的
 * 瞬时状态，认领式投递按忙退避重投）；
 * 只有目录已就绪且确实没有这个 key 才报 MODEL_NOT_FOUND / MODEL_NOT_ASSIGNED。拒发一律走
 * `rejectSend`，认领式投递据此释放认领、留待下次投递；等目录期间切了账号则带
 * `SEND_REJECT_REASON.ACCOUNT_SWITCHED` 拒发，不写错误通知（那条对话已不属于当前账号）。
 */
import { SEND_REJECT_REASON } from "../../entities/chat/segmentTypes";
import type { SendMessageOptions } from "../../entities/chat/types";
import { createDabErrorDetail, DAB_ERROR_CODE } from "../../entities/errors";
import { withErrorNotice } from "../../features/chat/errors/errorNoticeFactory";
import { isCurrentAccountScopeGeneration } from "../../platform/accountScope";
import { logger } from "../../platform/log";
import {
  consumeCatalogRefreshDue,
  MODEL_CATALOG_PRESEND_REFRESH_TIMEOUT_MS,
} from "../modelCatalogRefresh";
import { isAuthorizedModelKey, useModelStore } from "../modelStore";
import type { ChatGet, ChatSet } from "./actionTypes";
import { rejectSend, rejectSendWithReason } from "./sendRejection";

/** 发送前等模型目录刷新的上限（ms）；远小于认领式投递等落盘的超时（90s）。 */
export const MODEL_CATALOG_WAIT_TIMEOUT_MS = 15_000;
/** 系统轮遇到 unavailable 目录时两次触发刷新的最小间隔（ms）；间隔内直接软拒绝。 */
export const MODEL_CATALOG_SYSTEM_REFRESH_INTERVAL_MS = 5_000;

/** 上一次由发送闸门发起目录刷新的时刻；只用于系统轮的刷新节流。 */
let lastGateRefreshAt = Number.NEGATIVE_INFINITY;

type CatalogState = ReturnType<typeof useModelStore.getState>;
type CatalogStatus = CatalogState["catalogStatus"];

/** 目录已有确定结论：有模型（ready）或明确没分配模型（empty）。 */
export function isCatalogSettled(status: CatalogStatus): boolean {
  return status === "ready" || status === "empty";
}

function shouldWaitForCatalog(state: CatalogState, systemTurn: boolean): boolean {
  if (state.loading) return true;
  if (isCatalogSettled(state.catalogStatus)) return false;
  if (!systemTurn || state.catalogStatus === "idle") return true;
  return Date.now() - lastGateRefreshAt >= MODEL_CATALOG_SYSTEM_REFRESH_INTERVAL_MS;
}

/** 模型不可用时的错误详情：目录未就绪报「暂不可用」，已就绪才报找不到 / 未分配。 */
export function modelGateErrorDetail(requestedModelKey: string, status: CatalogStatus) {
  if (!isCatalogSettled(status)) {
    return createDabErrorDetail(
      DAB_ERROR_CODE.MODEL_POLICY_UNAVAILABLE,
      "Model catalog is not available yet",
      { retryable: true },
    );
  }
  const code = requestedModelKey
    ? DAB_ERROR_CODE.MODEL_NOT_FOUND
    : DAB_ERROR_CODE.MODEL_NOT_ASSIGNED;
  return createDabErrorDetail(code, "A current authorized model must be selected", {
    retryable: false,
  });
}

/** 刷新模型目录并等它结束；已在刷新就等那一次。超过 `timeoutMs` 不再等。 */
export async function awaitModelCatalog(
  timeoutMs: number = MODEL_CATALOG_WAIT_TIMEOUT_MS,
): Promise<void> {
  let stop = (): void => undefined;
  const settled = new Promise<void>((resolve) => {
    const state = useModelStore.getState();
    if (!state.loading) {
      lastGateRefreshAt = Date.now();
      void state.loadModels().finally(resolve);
      return;
    }
    stop = useModelStore.subscribe((next) => {
      if (!next.loading) resolve();
    });
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  try {
    await Promise.race([settled, timeout]);
  } finally {
    clearTimeout(timer);
    stop();
  }
}

interface ModelGateContext {
  options: SendMessageOptions;
  requestedModelKey: string;
  generation: number;
  set: ChatSet;
  get: ChatGet;
}

function rejectForModel(context: ModelGateContext, status: CatalogStatus): void {
  const { options, requestedModelKey, set, get } = context;
  if (options.systemOrigin && !isCatalogSettled(status)) {
    rejectSendWithReason(
      options,
      SEND_REJECT_REASON.MODEL_CATALOG_PENDING,
      `[send] 模型目录未就绪，系统轮稍后重投 model=${requestedModelKey || "<empty>"}`,
    );
    return;
  }
  const detail = modelGateErrorDetail(requestedModelKey, status);
  // 草稿会话没有 threadId，但用户正对着 activeThreadId 输入；通知必须落到它身上，
  // 否则输入被清空却什么都不显示（静默阻断）。
  const noticeThreadId = options.threadId || get().activeThreadId;
  if (noticeThreadId) {
    set((state) => ({
      errorNoticeByThread: withErrorNotice(state.errorNoticeByThread, {
        threadId: noticeThreadId,
        detail,
      }),
    }));
  }
  const reason = isCatalogSettled(status) ? "未选择当前授权模型" : "模型目录暂不可用";
  rejectSend(options, "warn", `[send] ${reason} model=${requestedModelKey || "<empty>"}`);
}

/**
 * 用户手动发送、目录太旧或窗口刚回到前台时（`modelCatalogRefresh`）：先短等一次目录刷新再重入
 * `sendMessage`。重入不钉模型——刚下架的模型在刷新时已按回退顺序落位，要按新结果重新解析。
 */
function deferForStaleCatalog(context: ModelGateContext): boolean {
  const { options, generation, get } = context;
  if (options.systemOrigin) return false;
  const state = useModelStore.getState();
  if (state.loading || !isCatalogSettled(state.catalogStatus)) return false;
  if (!consumeCatalogRefreshDue()) return false;
  const threadId = options.threadId || get().activeThreadId || undefined;
  void awaitModelCatalog(MODEL_CATALOG_PRESEND_REFRESH_TIMEOUT_MS).then(() => {
    if (!isCurrentAccountScopeGeneration(generation)) {
      logger.warn("[send] 发前刷新目录期间账号已切换，放弃发送");
      options.onRejected?.(SEND_REJECT_REASON.ACCOUNT_SWITCHED);
      return;
    }
    get().sendMessage({ ...options, threadId });
  });
  return true;
}

/**
 * 模型授权闸门。返回 true 表示本次发送已被拒绝，或已延后到目录刷新后再以同样参数重入
 * `sendMessage`；调用方直接结束。
 */
export function gateSendModel(context: ModelGateContext): boolean {
  const { options, requestedModelKey, generation, get } = context;
  if (deferForStaleCatalog(context)) return true;
  const state = useModelStore.getState();
  if (isAuthorizedModelKey(state.models, requestedModelKey)) return false;
  if (!shouldWaitForCatalog(state, Boolean(options.systemOrigin))) {
    rejectForModel(context, state.catalogStatus);
    return true;
  }
  // 重入时钉住目标对话与模型，免得等待期间切了标签、换了默认模型，把这一轮发到别处。
  const threadId = options.threadId || get().activeThreadId || undefined;
  void awaitModelCatalog().then(() => {
    if (!isCurrentAccountScopeGeneration(generation)) {
      logger.warn(`[send] 等模型目录期间账号已切换，放弃发送 model=${requestedModelKey}`);
      options.onRejected?.(SEND_REJECT_REASON.ACCOUNT_SWITCHED);
      return;
    }
    const next = useModelStore.getState();
    if (isAuthorizedModelKey(next.models, requestedModelKey)) {
      get().sendMessage({ ...options, threadId, modelKey: requestedModelKey });
      return;
    }
    rejectForModel(context, next.loading ? "unavailable" : next.catalogStatus);
  });
  return true;
}

export function resetModelGateForTests(): void {
  lastGateRefreshAt = Number.NEGATIVE_INFINITY;
}
