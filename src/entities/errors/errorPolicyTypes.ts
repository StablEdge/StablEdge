/** 错误条目录（DAB / 前端本地）共用的定义形状；单独成文件，避免两份目录互相 import。 */
export type DabRetryMode =
  | "none"
  | "bounded"
  | "backoff"
  | "wait_same_attempt"
  | "rebase"
  | "continue"
  | "accounting_hold";

/**
 * `pick_model`：错误条上就地给出候选模型与选择器（换个模型再发）。
 * `recharge`：个人余额不足，错误条换成余额说明 +「去充值」+「我已充值，重试」。
 */
export type DabErrorAction =
  | "retry"
  | "refresh_models"
  | "pick_model"
  | "recharge"
  | "verify_real_name"
  | "new_conversation"
  | "dismiss";

export interface DabErrorDefinition {
  textKey: string;
  retryMode: DabRetryMode;
  actions: readonly DabErrorAction[];
  refreshModels?: boolean;
  clearInvalidModel?: boolean;
  blockInference?: boolean;
  /**
   * 服务端标了 `retryable=false`（不许自动重试），但用户在别处处理完（如充值）后可以手动重跑
   * 这一轮。只影响错误条上的手动重试入口，不引入任何自动重试。
   */
  manualRetry?: boolean;
  /**
   * 出现这条错误后是否暂停预发送队列。true：原样再发下一条大概率还会失败
   * （凭据 / 额度 / 模型 / 依赖不可用 / 历史已破损），停下等用户处理；
   * false：只影响本次请求、可自愈，队列照常接着发。强制发送不受影响。
   */
  pausesQueue: boolean;
}
