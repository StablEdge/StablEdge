/**
 * 宿主权威凭据 broker 的前端门面。
 *
 * # 为什么前端不再自己管 token
 *
 * 旧模型里前端、宿主、Sidecar 各持一份 token 副本，靠前端在刷新后异步推送来对齐。
 * 那个对齐窗口内三方看到的凭据可以不同，于是"流刚建立时偶发 401"成了无法通过调参
 * 消除的问题。
 *
 * 现在 refresh token 只存在于宿主进程，`refresh` 与 `switch_company` 也只在宿主发生。
 * 前端能做的只有三件事：把登录结果移交宿主、按需要一份当前有效的 token、以及请宿主
 * 撤销会话。**没有**"前端认为自己的 token 还新鲜"这种状态，因此也就没有那个窗口。
 */

import type { CredentialSessionView, CredentialTokenView } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";

export type { CredentialSessionView, CredentialTokenView };

/** 移交给宿主的完整会话。 */
export type HostSessionHandoff = {
  /** 形如 `{origin}/api/v1`，宿主用它做 userbackend op 分发。 */
  baseUrl: string;
  /** userbackend 源站。 */
  backendUrl: string;
  /** DAB 源站。 */
  agentBackendUrl: string;
  userUuid: string;
  username: string | null;
  userAccess: string;
  refreshToken: string;
  /** 登录时确定的 refresh session 固定截止时间；轮转 refresh token 时不得延长。 */
  refreshExpiresAt: string | null;
  /** 企业 access token；个人上下文留空。 */
  enterpriseAccess: string | null;
  companyUuid: string | null;
  /** 企业上下文下必填——宿主没有它就无法续期企业 token。 */
  companyUserUuid: string | null;
};

/**
 * 把登录 / 选企结果移交宿主。
 *
 * 调用成功后前端应当立即丢弃本地的 refresh token 副本：留着它只会让"谁是权威"重新
 * 变得含糊。
 */
export async function installHostSession(
  handoff: HostSessionHandoff,
): Promise<CredentialSessionView> {
  return await invokeCmd(CMD.CREDENTIAL_SESSION_INSTALL, { payload: handoff });
}

/**
 * 请宿主撤销当前会话。
 *
 * `notifyServer` 默认为真（真正登出）。切企业等"本地换语境但保留服务端会话"的场景
 * 必须传 `false`，否则会把仍要用的 refresh token 一起作废。
 */
export async function revokeHostSession(reason: string, notifyServer = true): Promise<void> {
  await invokeCmd(CMD.CREDENTIAL_SESSION_REVOKE, { reason, notifyServer });
}

/** 在宿主侧切换企业上下文。 */
export async function switchHostCompany(
  companyUserUuid: string,
  companyUuid?: string,
): Promise<CredentialSessionView> {
  return await invokeCmd(CMD.CREDENTIAL_COMPANY_SWITCH, { companyUserUuid, companyUuid });
}

/** 读取宿主当前的凭据会话；未登录时为 `null`。 */
export async function getHostSession(): Promise<CredentialSessionView | null> {
  return await invokeCmd(CMD.CREDENTIAL_SESSION_GET);
}

/**
 * 请宿主强制 `op=refresh` 一次并按响应重判 `mustChangePassword`（Q-91）。改密成功后、或从宿主 /
 * Sidecar 拿到强制改密错误码后调用；前端不能自己宣布「已改密」，只认返回视图里的标志。
 */
export async function refreshHostSession(): Promise<CredentialSessionView> {
  return await invokeCmd(CMD.CREDENTIAL_SESSION_REFRESH);
}

export type HostTokenRequest = {
  minimumTtlSeconds?: number;
  /**
   * 要 user-first token 而不是访问 DAB 的有效 token。
   *
   * userbackend 的 `op` 接口（列企业、切企业、读本人资料）只认 user-first token，把
   * 企业 token 发过去会被拒；DAB 反之。两者混用是一类只在特定上下文下才复现的鉴权
   * 失败，因此必须由调用方显式声明。
   */
  userFirst?: boolean;
};

/**
 * 取一份满足最小 TTL 的凭据。
 *
 * 取代旧的 `ensureFreshToken()`：过期判定与刷新都在宿主完成，必要时本调用会等到刷新
 * 结束。失败时抛出宿主的结构化错误，**不返回**任何降级值——拿着一份可能已过期的
 * token 发请求，得到的只是一次更难诊断的 401。
 */
export async function ensureHostToken(
  request: HostTokenRequest = {},
): Promise<CredentialTokenView> {
  return await invokeCmd(CMD.CREDENTIAL_TOKEN_ENSURE, {
    minimumTtlSeconds: request.minimumTtlSeconds,
    userFirst: request.userFirst,
  });
}

/**
 * 尽力而为地取凭据，失败返回 `null`。
 *
 * 只用于"取不到就跳过"且不影响用户可见结果的旁路。用户发起的操作必须用
 * [`ensureHostToken`]，让失败可见。
 */
export async function tryEnsureHostToken(
  request: HostTokenRequest = {},
): Promise<CredentialTokenView | null> {
  try {
    return await ensureHostToken(request);
  } catch (error) {
    logger.warn("[auth] host credential unavailable", error);
    return null;
  }
}
