import { DAB_ERROR_CODE } from "./dabErrorCodes";
import type { DabErrorDefinition } from "./errorPolicyTypes";

type DabAccountGateErrorCode =
  | typeof DAB_ERROR_CODE.AGENT_ACCESS_DENIED
  | typeof DAB_ERROR_CODE.PERSONAL_BALANCE_INSUFFICIENT
  | typeof DAB_ERROR_CODE.COMPANY_BALANCE_INSUFFICIENT
  | typeof DAB_ERROR_CODE.REAL_NAME_REQUIRED
  | typeof DAB_ERROR_CODE.PERSONAL_CHAT_NOT_ENABLED
  | typeof DAB_ERROR_CODE.NO_AVAILABLE_MODELS
  | typeof DAB_ERROR_CODE.USER_NOT_USABLE
  | typeof DAB_ERROR_CODE.USER_IDENTITY_REQUIRED
  | typeof DAB_ERROR_CODE.ORIGIN_NOT_TRUSTED;

/**
 * 账号准入门槛类 DAB wire code 的错误条策略，由 `dabErrorCatalog.ts` 展开合入
 * `DAB_ERROR_CATALOG`；`pausesQueue` 口径与主目录相同。换模型、原样重发都没用，一律不自动重试。
 */
export const DAB_ACCOUNT_GATE_ERROR_CATALOG = {
  // 企业成员没有桌面智能体权限：只能找管理员开通。
  [DAB_ERROR_CODE.AGENT_ACCESS_DENIED]: {
    textKey: "errors.codes.agentAccessDenied",
    retryMode: "none",
    actions: ["dismiss"],
    blockInference: true,
    pausesQueue: true,
  },
  // 个人账号（Q-301/302/304）：充值到账或网页完成实名后，由用户点
  // 「我已充值，重试」/「我已实名，重试」手动重跑（`manualRetry`）。
  [DAB_ERROR_CODE.PERSONAL_BALANCE_INSUFFICIENT]: {
    textKey: "errors.codes.personalBalanceInsufficient",
    retryMode: "none",
    actions: ["recharge", "retry", "dismiss"],
    manualRetry: true,
    pausesQueue: true,
  },
  // 公司钱包用完（P-037）：只能找管理员给公司充值。不给个人「去充值」，也不重试。
  [DAB_ERROR_CODE.COMPANY_BALANCE_INSUFFICIENT]: {
    textKey: "errors.codes.companyBalanceInsufficient",
    retryMode: "none",
    actions: ["dismiss"],
    blockInference: true,
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.REAL_NAME_REQUIRED]: {
    textKey: "errors.codes.realNameRequired",
    retryMode: "none",
    actions: ["verify_real_name", "retry", "dismiss"],
    manualRetry: true,
    pausesQueue: true,
  },
  // 个人对话开关关着（Q-305）：等后台放开，重试无用。
  [DAB_ERROR_CODE.PERSONAL_CHAT_NOT_ENABLED]: {
    textKey: "errors.codes.personalChatNotEnabled",
    retryMode: "none",
    actions: ["dismiss"],
    blockInference: true,
    pausesQueue: true,
  },
  // 账号一个可用模型都没有：等后台下发清单。
  [DAB_ERROR_CODE.NO_AVAILABLE_MODELS]: {
    textKey: "errors.codes.noAvailableModels",
    retryMode: "none",
    actions: ["dismiss"],
    blockInference: true,
    pausesQueue: true,
  },
  // 账号不可用的两个码只显示通用句（`reason` 是 UB 给的，不上屏）。各占一个文案键：
  // check:dab-errors 要求一码一键（两键文案相同）。
  [DAB_ERROR_CODE.USER_NOT_USABLE]: {
    textKey: "errors.codes.userNotUsable",
    retryMode: "none",
    actions: ["dismiss"],
    blockInference: true,
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.USER_IDENTITY_REQUIRED]: {
    textKey: "errors.codes.userIdentityRequired",
    retryMode: "none",
    actions: ["dismiss"],
    blockInference: true,
    pausesQueue: true,
  },
  // 仅 Me：Key 的地址还没确认。用户到「模型与供应商」信任地址后手动重跑；只卡这个供应商，
  // 换别的模型仍可用，所以不锁推理（不设 blockInference）。
  [DAB_ERROR_CODE.ORIGIN_NOT_TRUSTED]: {
    textKey: "errors.codes.originNotTrusted",
    retryMode: "none",
    actions: ["retry", "dismiss"],
    manualRetry: true,
    pausesQueue: true,
  },
} as const satisfies Record<DabAccountGateErrorCode, DabErrorDefinition>;
