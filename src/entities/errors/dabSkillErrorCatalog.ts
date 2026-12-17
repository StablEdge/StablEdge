import { DAB_ERROR_CODE } from "./dabErrorCodes";
import type { DabErrorDefinition } from "./errorPolicyTypes";

type DabSkillErrorCode =
  | typeof DAB_ERROR_CODE.ENCRYPTION_SKILL_MARKER_INVALID
  | typeof DAB_ERROR_CODE.ENCRYPTION_SKILL_TOOL_PAIR_INVALID
  | typeof DAB_ERROR_CODE.SKILL_EXECUTION_FORBIDDEN
  | typeof DAB_ERROR_CODE.SKILL_REQUEST_REF_FORBIDDEN
  | typeof DAB_ERROR_CODE.SKILL_VERSION_NOT_FOUND
  | typeof DAB_ERROR_CODE.SKILL_FRAGMENT_NOT_FOUND
  | typeof DAB_ERROR_CODE.SKILL_REQUEST_REF_CONFLICT
  | typeof DAB_ERROR_CODE.SKILL_VERSION_NOT_EXECUTABLE
  | typeof DAB_ERROR_CODE.SKILL_TOOL_RESULT_TOO_LARGE
  | typeof DAB_ERROR_CODE.SKILL_AUTHORITY_UNAVAILABLE;

/**
 * 企业 Skill（解封 / 授权 / 取片段）类 DAB wire code 的错误条策略，由 `dabErrorCatalog.ts`
 * 展开合入 `DAB_ERROR_CATALOG`；`pausesQueue` 口径与主目录相同。
 */
export const DAB_SKILL_ERROR_CATALOG = {
  // 加密技能标记 / 配对类错误留在历史里，同一会话每轮都会再失败，只能新建对话。
  [DAB_ERROR_CODE.ENCRYPTION_SKILL_MARKER_INVALID]: {
    textKey: "errors.codes.encryptionSkillMarkerInvalid",
    retryMode: "none",
    actions: ["new_conversation", "dismiss"],
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.ENCRYPTION_SKILL_TOOL_PAIR_INVALID]: {
    textKey: "errors.codes.encryptionSkillToolPairInvalid",
    retryMode: "none",
    actions: ["new_conversation", "dismiss"],
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.SKILL_EXECUTION_FORBIDDEN]: {
    textKey: "errors.codes.skillExecutionForbidden",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.SKILL_REQUEST_REF_FORBIDDEN]: {
    textKey: "errors.codes.skillRequestRefForbidden",
    retryMode: "none",
    actions: ["new_conversation", "dismiss"],
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.SKILL_VERSION_NOT_FOUND]: {
    textKey: "errors.codes.skillVersionNotFound",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.SKILL_FRAGMENT_NOT_FOUND]: {
    textKey: "errors.codes.skillFragmentNotFound",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.SKILL_REQUEST_REF_CONFLICT]: {
    textKey: "errors.codes.skillRequestRefConflict",
    retryMode: "none",
    actions: ["new_conversation", "dismiss"],
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.SKILL_VERSION_NOT_EXECUTABLE]: {
    textKey: "errors.codes.skillVersionNotExecutable",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: true,
  },
  // 只是这一次读取范围过大，下一条消息不受影响。
  [DAB_ERROR_CODE.SKILL_TOOL_RESULT_TOO_LARGE]: {
    textKey: "errors.codes.skillToolResultTooLarge",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: false,
  },
  [DAB_ERROR_CODE.SKILL_AUTHORITY_UNAVAILABLE]: {
    textKey: "errors.codes.skillAuthorityUnavailable",
    retryMode: "bounded",
    actions: ["retry", "dismiss"],
    pausesQueue: true,
  },
} as const satisfies Record<DabSkillErrorCode, DabErrorDefinition>;
