/**
 * 提交会话时企业与个人两条路共用的三步：切宿主身份、移交宿主会话、失败时给人看的一句。
 *
 * 企业见 `authStoreContext.persistCompanySession`，个人见 `authPersonalSession`（Q-305）。
 */
import { authManager } from "../api/auth";
import { installHostSession } from "../api/auth/hostCredentials";
import { apiClient } from "../api/client";
import { CMD } from "../platform/commands";
import { ERROR_CODE } from "../platform/errorCodes";
import { CommandError, invokeCmd } from "../platform/invoke";
import { tAuth } from "../i18n/t";
import { authIssuerFromJwt, legacyUserIdFromJwt } from "./authIdentity";
import type { PrincipalKind } from "./authPrincipal";
import * as establishment from "./companyEstablishmentFailure";

/**
 * 会话从哪来，弄错会丢凭据：
 *
 * - `{ refreshToken, refreshExpiresAt }`：会话是刚交互式取得的（登录、从 keyring 恢复），需要连同
 *   服务端固定截止时间一起移交宿主；
 * - `"host-already-authoritative"`：宿主已经持有并刚刚更新过这份会话（切企业、接管宿主会话），
 *   此时前端手里**没有** refresh token，再「移交」一次只会用空值覆盖宿主的 RT，会话下一次续期就会死掉。
 */
export type SessionHandoff =
  | { refreshToken: string; refreshExpiresAt: string | null }
  | "host-already-authoritative";

/** 切宿主作用域；`token` 是用来取旧账号 ID 与签发方的 JWT（企业用企业 token，个人用 user token）。 */
export async function setHostActiveIdentity(params: {
  userId: string;
  tenantId: string;
  token: string;
  username: string;
  principalKind: PrincipalKind;
}): Promise<void> {
  await invokeCmd(CMD.AUTH_SET_ACTIVE_IDENTITY, {
    backendUserId: params.userId,
    tenantId: params.tenantId,
    legacyBackendUserId: legacyUserIdFromJwt(params.token, params.userId) || null,
    // 后端换过账号 ID 形态（整数 uid → user_uuid）且 JWT 不再带旧 ID；登录名是
    // 宿主凭以认领旧数据根的最后一条线索，缺了它老用户升级后会拿到空目录。
    username: params.username.trim() || null,
    authIssuer:
      authIssuerFromJwt(params.token) ||
      authManager.serverBaseUrl ||
      apiClient.baseUrl ||
      "stabledge:backend",
    principalKind: params.principalKind,
  });
}

/**
 * 把会话移交宿主，由它落盘并从此独占 token 轮转。
 *
 * 这里**不再**由前端写 keyring：宿主每次轮转 refresh token 都会写同一个槽位，前端若也写，
 * 就可能用登录时那份已被轮转掉的旧 RT 覆盖宿主刚写下的新 RT，下次恢复会话时重放旧 RT
 * 直接撞上「会话被盗用」。个人会话的企业 token 与企业 ID 都传 null。
 */
export async function handOffHostSession(
  handoff: SessionHandoff,
  session: {
    userUuid: string;
    username: string;
    userAccess: string;
    enterpriseAccess: string | null;
    companyUuid: string | null;
    companyUserUuid: string | null;
  },
): Promise<void> {
  if (handoff === "host-already-authoritative") return;
  await installHostSession({
    baseUrl: apiClient.baseUrl,
    backendUrl: authManager.serverBaseUrl,
    agentBackendUrl: authManager.agentUrl,
    userUuid: session.userUuid,
    username: session.username || null,
    userAccess: session.userAccess,
    refreshToken: handoff.refreshToken,
    refreshExpiresAt: handoff.refreshExpiresAt,
    enterpriseAccess: session.enterpriseAccess,
    companyUuid: session.companyUuid,
    companyUserUuid: session.companyUserUuid,
  });
}

/** 作用域已开始改动后失败：keyring 不可用单独说，其余按「切换作用域」阶段给提示。 */
export function scopeFailureMessage(e: unknown): string {
  return CommandError.is(e) && e.code === ERROR_CODE.AUTH_SESSION_OP_FAILED
    ? tAuth("error.keyringUnavailable")
    : establishment.switchCompanyFailedMessage(establishment.STAGE.HOST_SCOPE, e);
}
