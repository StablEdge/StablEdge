/**
 * 错误条文案按形态取：本地模型核心（Me）里用户用自己的 Key 直连服务商，没有「管理员」「分配」
 * 可找，几个跟供应商有关的码换成「去模型设置检查 Key」的说法并给出跳转；其余码沿用目录里的文案。
 * 宿主出口拒绝的码也在这里给 Me 的说法：地址未信任沿用目录文案、只加模型设置入口；取不到 Key、
 * 地址范围不对、鉴权方式 / 请求方式不支持不在 DAB 目录里，按认不出的码处理（不自动重试、暂停排队），
 * 只换文案。宿主凭据码（`CREDENTIAL_*`，团队账号的登录会话）在 Me 里只可能来自团队版才有的功能，一律说
 * 「需要团队版账号」（P-004）。通用层的码引用 codegen 生成的 `SIDECAR_PIPE_ERROR`（真源 `ipc/sidecar_pipe_codes.rs`）。
 * 团队版原样返回目录文案。
 */
import { DAB_ERROR_CODE } from "../../entities/errors";
import { SIDECAR_PIPE_ERROR } from "../../generated/ipc_constants";
import { BUILD_CAPS } from "../../platform/buildFlavor";
import { ME_UPSTREAM_DENIAL } from "./meCoreTypes";

/** 模型设置页（设置 › 模型），与输入框提示条、模型选择器里的「去添加」同一页。 */
export const ME_MODEL_SETTINGS_PAGE = "agent.model";

/**
 * 文案键默认在 chat 命名空间；「还没有可用模型」与模型页、输入框提示条共用 settings 里的那条。
 * 默认给「去模型设置」入口；只能换模型、改设置没用的码标 `settings: false`。
 */
const ME_TEXT: Readonly<Record<string, { textKey: string; ns?: string; settings?: false }>> = {
  [DAB_ERROR_CODE.MODEL_NOT_ASSIGNED]: { textKey: "meCore.status.noModels", ns: "settings" },
  [DAB_ERROR_CODE.PROVIDER_AUTH_FAILED]: { textKey: "errors.me.providerAuthFailed" },
  [DAB_ERROR_CODE.PROVIDER_QUOTA_EXHAUSTED]: { textKey: "errors.me.providerQuotaExhausted" },
  [DAB_ERROR_CODE.PROVIDER_KEY_UNAVAILABLE]: { textKey: "errors.me.providerKeyUnavailable" },
  [DAB_ERROR_CODE.ORIGIN_NOT_TRUSTED]: { textKey: "errors.codes.originNotTrusted" },
  [SIDECAR_PIPE_ERROR.UPSTREAM_AUTH_UNAVAILABLE]: { textKey: "errors.me.upstreamAuthUnavailable" },
  [SIDECAR_PIPE_ERROR.UPSTREAM_PRIVATE_ADDRESS]: { textKey: "errors.me.upstreamPrivateAddress" },
  [SIDECAR_PIPE_ERROR.UPSTREAM_PUBLIC_ADDRESS]: { textKey: "errors.me.upstreamPublicAddress" },
  [SIDECAR_PIPE_ERROR.UPSTREAM_BLOCKED_ADDRESS]: { textKey: "errors.me.upstreamBlockedAddress" },
  [SIDECAR_PIPE_ERROR.UPSTREAM_AUTH_SELF_SIGNED]: {
    textKey: "errors.me.upstreamAuthSelfSigned",
    settings: false,
  },
  [ME_UPSTREAM_DENIAL.AUTH_PLACEMENT_UNSUPPORTED]: {
    textKey: "errors.me.upstreamAuthPlacementUnsupported",
    settings: false,
  },
};

const ME_UNKNOWN_TEXT_KEY = "errors.me.unknown";
/** 宿主凭据错误码的公共前缀（`LeaseError::code`，与 `python/app/credentials/lease.py` 同源）。 */
const CREDENTIAL_CODE_PREFIX = "CREDENTIAL_";
const ME_ACCOUNT_REQUIRED_TEXT_KEY = "errors.me.accountRequired";

export interface ErrorNoticeText {
  textKey: string;
  /** 不在 chat 命名空间时给出。 */
  ns?: string;
  /** 错误条上给「去模型设置」入口。 */
  openModelSettings: boolean;
}

export function errorNoticeText(decision: {
  code: string;
  known: boolean;
  textKey: string;
}): ErrorNoticeText {
  if (!BUILD_CAPS.LOCAL_MODEL_CORE) return { textKey: decision.textKey, openModelSettings: false };
  const me = ME_TEXT[decision.code];
  if (me) {
    const text: ErrorNoticeText = { textKey: me.textKey, openModelSettings: me.settings !== false };
    return me.ns ? { ...text, ns: me.ns } : text;
  }
  if (decision.code.startsWith(CREDENTIAL_CODE_PREFIX)) {
    return { textKey: ME_ACCOUNT_REQUIRED_TEXT_KEY, openModelSettings: false };
  }
  if (!decision.known) return { textKey: ME_UNKNOWN_TEXT_KEY, openModelSettings: false };
  return { textKey: decision.textKey, openModelSettings: false };
}
