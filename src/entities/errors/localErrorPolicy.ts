import type { DabErrorDefinition } from "./errorPolicyTypes";
import { HOST_CHAT_ERROR_CODE, LOCAL_ERROR_CODE, type LocalErrorCode } from "./localErrorCodes";

/**
 * 前端本地码与常见宿主码的错误条目录，与 `DAB_ERROR_CATALOG` 同型并同样强制穷举。
 * `decideDabError` 先查 DAB 目录再查这里，都没命中才落到 unknown。
 *
 * 除 `CACHE_BOUNDARY_PERSIST_FAILED` 外都没有重试按钮（重发由用户在输入框完成），所以是 `retryMode: "none"`，
 * 保持 `canRetry=false`，与它们此前落到 unknown 时的行为一致。缓存边界那条在模型调用之前就停了，
 * 原地重跑安全（仍受 `turnRetry` 的「轮内没执行过工具」限制），给 bounded 重试。
 */
export const LOCAL_ERROR_CATALOG = {
  [LOCAL_ERROR_CODE.THREAD_HYDRATION_FAILED]: {
    textKey: "errors.codes.threadHydrationFailed",
    retryMode: "none",
    actions: ["dismiss"],
    // 水合记录已撤销，下一条发送会重新补全。
    pausesQueue: false,
  },
  [LOCAL_ERROR_CODE.THREAD_SAVE_FAILED]: {
    textKey: "errors.codes.threadSaveFailed",
    retryMode: "none",
    actions: ["dismiss"],
    // 内容仍在内存里，下一条发送前自动补存。
    pausesQueue: false,
  },
  [LOCAL_ERROR_CODE.MODE_SWITCH_FAILED]: {
    textKey: "errors.codes.modeSwitchFailed",
    retryMode: "none",
    actions: ["dismiss"],
    // 暂存的切换还在，接着发会在用户未确认的模式下跑，先停下。
    pausesQueue: true,
  },
  [LOCAL_ERROR_CODE.THREAD_FORK_FAILED]: {
    textKey: "errors.codes.threadForkFailed",
    retryMode: "none",
    actions: ["dismiss"],
    // 分叉失败不影响原对话的发送。
    pausesQueue: false,
  },
  [LOCAL_ERROR_CODE.TURN_INTERRUPTED_APP_EXIT]: {
    textKey: "errors.codes.turnInterruptedAppExit",
    retryMode: "none",
    actions: ["dismiss"],
    // 只是告知上一轮没跑完；再发一条就是用户的决定，不拦后续发送。
    pausesQueue: false,
  },
  [LOCAL_ERROR_CODE.SKILL_RESULT_RETRY_FAILED]: {
    textKey: "errors.codes.skillResultRetryFailed",
    retryMode: "none",
    actions: ["dismiss"],
    // 被拒的结果已在历史里换成占位文本，下一条不会再撞同一个错，不必拦队列。
    pausesQueue: false,
  },
  [LOCAL_ERROR_CODE.SKILL_RESULT_UNLOCATABLE]: {
    textKey: "errors.codes.skillResultUnlocatable",
    retryMode: "none",
    actions: ["dismiss"],
    // 历史没改，队列里的下一条大概率再被拒，先停下让用户决定。
    pausesQueue: true,
  },
  [LOCAL_ERROR_CODE.IMAGE_REQUEST_REJECTED]: {
    textKey: "errors.codes.imageRequestRejected",
    retryMode: "none",
    actions: ["pick_model", "dismiss"],
    pausesQueue: true,
  },
  [LOCAL_ERROR_CODE.TOOL_ARGUMENTS_EMPTY_LOOP]: {
    textKey: "errors.codes.toolArgumentsEmptyLoop",
    retryMode: "none",
    actions: ["dismiss"],
    // 这一轮的模型在反复吐空参数，队列里的下一条大概率还落到它身上；先停下让用户重试或换模型。
    pausesQueue: true,
  },
  [LOCAL_ERROR_CODE.REQUEST_VALIDATION_FAILED]: {
    textKey: "errors.codes.requestValidationFailed",
    retryMode: "none",
    actions: ["dismiss"],
    // 参数不合法只影响这一次请求，原样重发也不会过，但不必拦对话队列。
    pausesQueue: false,
  },
  [LOCAL_ERROR_CODE.CACHE_BOUNDARY_PERSIST_FAILED]: {
    textKey: "errors.codes.cacheBoundaryPersistFailed",
    retryMode: "bounded",
    actions: ["retry", "dismiss"],
    // 先停住队列：自动重跑（或用户点重试）开流时 beginTurn 会清掉暂停，重跑不了就留给用户决定。
    pausesQueue: true,
  },
  [HOST_CHAT_ERROR_CODE.AGENT_OP_FAILED]: {
    textKey: "errors.codes.agentOpFailed",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: true,
  },
  [HOST_CHAT_ERROR_CODE.SIDECAR_OP_FAILED]: {
    textKey: "errors.codes.sidecarOpFailed",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: true,
  },
  [HOST_CHAT_ERROR_CODE.SCOPE_STALE]: {
    textKey: "errors.codes.scopeStale",
    retryMode: "none",
    actions: ["dismiss"],
    // 账号已换代，队列里的消息属于旧账号上下文。
    pausesQueue: true,
  },
  [HOST_CHAT_ERROR_CODE.SCOPE_WRITE_FROZEN]: {
    textKey: "errors.codes.scopeWriteFrozen",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: true,
  },
  [HOST_CHAT_ERROR_CODE.MAINTENANCE_ACTIVE]: {
    textKey: "errors.codes.maintenanceActive",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: true,
  },
  [HOST_CHAT_ERROR_CODE.CREDENTIAL_NOT_AUTHENTICATED]: {
    // 个人版由 `errorNoticeText` 换成 Me 的说法（`CREDENTIAL_*` 前缀）。
    textKey: "errors.codes.credentialNotAuthenticated",
    retryMode: "none",
    actions: ["dismiss"],
    // 没有登录会话，队列里的下一条同样发不出去，先停下等用户重新登录。
    pausesQueue: true,
  },
} as const satisfies Record<LocalErrorCode, DabErrorDefinition>;
