import { ERROR_CODE } from "../../platform/errorCodes";

/**
 * 前端自己合成、写进聊天错误条的本地码；不是 DAB wire code，不得并入 `DAB_ERROR_CODE`。
 * 字符串值同时是错误详情 / 日志里的 `code`，改名会让旧日志对不上，不要随意改。
 */
export const LOCAL_ERROR_CODE = {
  /** 发送前补全完整对话失败，本次消息未发出。 */
  THREAD_HYDRATION_FAILED: "THREAD_HYDRATION_FAILED",
  /** 对话落盘失败；内容仍在内存里，下次发送前会补存。 */
  THREAD_SAVE_FAILED: "THREAD_SAVE_FAILED",
  /** 发送前落地暂存的模式切换失败，本次消息未发出。 */
  MODE_SWITCH_FAILED: "MODE_SWITCH_FAILED",
  /** 分叉对话被拒绝或宿主分叉命令失败。 */
  THREAD_FORK_FAILED: "THREAD_FORK_FAILED",
  /** 上次一轮进行到一半应用就退出了（宿主中断记录仍是 running / app_exit）。 */
  TURN_INTERRUPTED_APP_EXIT: "TURN_INTERRUPTED_APP_EXIT",
  /**
   * sidecar 本地码（与 `python/app/agent/skill_result_constants.py` 同值，Q279）：DAB 拒收的技能结果
   * 已换成占位文本重发一次仍被拒，本轮结束。
   */
  SKILL_RESULT_RETRY_FAILED: "SKILL_RESULT_RETRY_FAILED",
  /** sidecar 本地码（Q279）：DAB 拒收了技能结果但没给 tool_use_id，没法定位替换，本轮结束。 */
  SKILL_RESULT_UNLOCATABLE: "SKILL_RESULT_UNLOCATABLE",
  /**
   * sidecar 本地码（与 `python/app/agent/services/empty_args_guard.py` 同值）：同一轮里模型连续多次
   * 调用同一工具都没给出完整参数（空参数或缺必需字段），本轮已停止以免空转。
   */
  TOOL_ARGUMENTS_EMPTY_LOOP: "TOOL_ARGUMENTS_EMPTY_LOOP",
  /** 仅实际带图的推理请求被拒绝时由 sidecar 发出；不按模型名猜测。 */
  IMAGE_REQUEST_REJECTED: "IMAGE_REQUEST_REJECTED",
  /**
   * DAB 的 FastAPI 参数校验失败（422，`detail` 是校验错误数组而不是 `{code,message}`）。
   * 数组内容不展示，统一落到「请求参数无效」（0044：record_uuid 格式不对等）。
   */
  REQUEST_VALIDATION_FAILED: "REQUEST_VALIDATION_FAILED",
  /**
   * sidecar 本地码（与 `python/app/agent/context/cache_boundary_constants.py` 同值）：调模型前把缓存边界
   * 写进本机宿主，宿主判请求无效或回执对不上，本轮停止（409 / 超时已在 sidecar 降级，不会到这里）。
   * 错误帧带 `retryable=true`，`cacheBoundaryAutoRetry` 自动重跑一次。
   */
  CACHE_BOUNDARY_PERSIST_FAILED: "CACHE_BOUNDARY_PERSIST_FAILED",
} as const;

/**
 * 会经 `CommandError` 落进聊天错误条、值得给专门文案的宿主码。
 * 值引用宿主错误码常量表，不在这里另写字符串；其余宿主码仍走 unknown。
 */
export const HOST_CHAT_ERROR_CODE = {
  AGENT_OP_FAILED: ERROR_CODE.AGENT_OP_FAILED,
  SIDECAR_OP_FAILED: ERROR_CODE.SIDECAR_OP_FAILED,
  SCOPE_STALE: ERROR_CODE.SCOPE_STALE,
  SCOPE_WRITE_FROZEN: ERROR_CODE.SCOPE_WRITE_FROZEN,
  MAINTENANCE_ACTIVE: ERROR_CODE.MAINTENANCE_ACTIVE,
  /**
   * 宿主凭据码（`src-tauri/src/credentials/lease.rs::LeaseError::code`，与 `python/app/credentials/lease.py`
   * 同源；不在宿主错误码常量表里）：宿主没有登录会话。发送前预检与流内租约失败都会带到错误条（P-006）。
   */
  CREDENTIAL_NOT_AUTHENTICATED: "CREDENTIAL_NOT_AUTHENTICATED",
} as const;

export type LocalErrorCode =
  | (typeof LOCAL_ERROR_CODE)[keyof typeof LOCAL_ERROR_CODE]
  | (typeof HOST_CHAT_ERROR_CODE)[keyof typeof HOST_CHAT_ERROR_CODE];

const KNOWN_LOCAL_CODES: ReadonlySet<string> = new Set<string>([
  ...Object.values(LOCAL_ERROR_CODE),
  ...Object.values(HOST_CHAT_ERROR_CODE),
]);

export function isKnownLocalErrorCode(value: string): value is LocalErrorCode {
  return KNOWN_LOCAL_CODES.has(value);
}
