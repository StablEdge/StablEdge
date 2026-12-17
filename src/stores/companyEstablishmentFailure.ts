import { UserBackendError } from "../api/auth/userBackend";
import { TEAM_AUTH } from "../flavor/teamAuth";
import { tAuth } from "../i18n/t";
import { CommandError } from "../platform/invoke";

/**
 * 建立企业会话的阶段。登录选企与会话内切企业串了好几步，任何一步失败都落到同一句
 * “切换企业失败”，用户只能截一张图来报障——阶段和错误码必须跟着文案一起出现在屏幕上，
 * 生产包的前端 warn 不落盘，截图是唯一能拿到的证据。
 */
export const STAGE = {
  /** userbackend `switch_company` 换企业 token。 */
  SWITCH_COMPANY: "switch_company",
  /** 换到 token 之后的准入检查、Host 作用域切换与会话移交。 */
  PERSIST_SESSION: "persist_session",
  /** Host 账号作用域已开始变更后失败（fail-closed 路径）。 */
  HOST_SCOPE: "host_scope",
  /** 会话内由宿主执行的切企业。 */
  HOST_SWITCH: "host_switch",
} as const;

export type EstablishmentStage = (typeof STAGE)[keyof typeof STAGE];

const DETAIL_SEPARATOR = " · ";
const NETWORK_FAILURE_LABEL = "network";
const HTTP_LABEL = "HTTP";
const MAX_DETAIL_PART_LENGTH = 48;

function clip(value: string): string {
  const trimmed = value.trim();
  return trimmed.length > MAX_DETAIL_PART_LENGTH
    ? trimmed.slice(0, MAX_DETAIL_PART_LENGTH)
    : trimmed;
}

/**
 * 只取错误的“种类”信息（阶段、HTTP 状态、业务码、命令错误码与失败子阶段），
 * 不带原始 message：后者可能含本地路径或服务端细节，不适合直接展示。
 */
export function companyEstablishmentFailureDetail(
  stage: EstablishmentStage,
  error: unknown,
): string {
  const parts: string[] = [stage];
  if (error instanceof UserBackendError) {
    if (error.httpStatus === 0 || error.code === 0) {
      parts.push(NETWORK_FAILURE_LABEL);
    } else {
      parts.push(`${HTTP_LABEL} ${error.httpStatus}`);
      if (error.code > 0) parts.push(String(error.code));
    }
  } else if (CommandError.is(error)) {
    parts.push(error.code);
    const subStage = error.details?.key;
    if (subStage) parts.push(clip(subStage));
  } else if (error instanceof Error) {
    parts.push(clip(error.name));
  }
  return parts.join(DETAIL_SEPARATOR);
}

/** 在本地化提示后附上诊断引用；引用是代码标识而非文案，不进 i18n。 */
export function withFailureDetail(message: string, detail: string): string {
  return `${message} [${detail}]`;
}

/**
 * “切换企业失败”提示 + 诊断引用。`switch_company` 被实名门禁拒绝（4501 / 4506）时原因已明确，
 * 直接给统一的「请先完成实名认证」（Q-99），不带诊断尾巴，登录页据此给出「去网页实名」。
 */
export function switchCompanyFailedMessage(stage: EstablishmentStage, error: unknown): string {
  if (error instanceof UserBackendError && error.isRealNameRequired) {
    return tAuth(TEAM_AUTH.realNameRequiredKey);
  }
  return withFailureDetail(
    tAuth("error.switchCompanyFailed"),
    companyEstablishmentFailureDetail(stage, error),
  );
}
