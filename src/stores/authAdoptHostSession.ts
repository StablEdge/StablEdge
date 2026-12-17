import { authManager } from "../api/auth";
import { ensureHostToken, getHostSession } from "../api/auth/hostCredentials";
import { opCompanies } from "../api/auth/userBackend";
import { apiClient } from "../api/client";
import { CMD } from "../platform/commands";
import { invokeCmd } from "../platform/invoke";
import { logger } from "../platform/log";
import { selectableCompanies } from "./authLogin";
import type { AuthStoreContext } from "./authStoreContext";

/**
 * 宿主进程里已有企业或个人会话时直接接管，不再重放 keyring 恢复。
 *
 * 宿主不会在启动时自行恢复会话，所以这里能读到会话，说明是另一个窗口登录的（或本窗口
 * 重载前装的）。重放恢复会调 `credential_session_install`：宿主先撤销旧上下文并取消
 * **所有窗口**在跑的流；探测阶段还可能用 keyring 里的 refresh token 在宿主之外轮转，
 * 让宿主手里那份 RT 失效。
 *
 * 返回 `null` 表示没有可接管的会话，调用方走常规恢复；返回 `ADOPT_PASSWORD_CHANGE_REQUIRED` 表示
 * 宿主标志为真（Q-91），调用方进宿主模式的改密页。
 */
export const ADOPT_PASSWORD_CHANGE_REQUIRED = "password_change_required";

export async function adoptHostSession(
  ctx: AuthStoreContext,
): Promise<boolean | null | typeof ADOPT_PASSWORD_CHANGE_REQUIRED> {
  let host: Awaited<ReturnType<typeof getHostSession>>;
  try {
    host = await getHostSession();
  } catch (e) {
    logger.warn("[auth] read host session failed", e);
    return null;
  }
  if (!host?.userUuid) return null;
  // 强制改密未完成：不列企业（会撞 4223），先改密；会话仍归宿主。
  if (host.mustChangePassword) return ADOPT_PASSWORD_CHANGE_REQUIRED;

  let deviceId = "";
  try {
    deviceId = await invokeCmd(CMD.AUTH_GET_DEVICE_ID);
    authManager.setDeviceId(deviceId);
  } catch {
    /* device_id optional */
  }
  // 快照不带身份种类：有 userUuid、companyUuid 为空就是个人会话（Q-305，对齐稿 §3）。
  if (!host.companyUuid) {
    const userToken = await ensureHostToken({ userFirst: true });
    const username = host.username ?? "";
    return await ctx.persistPersonalSession({
      userUuid: host.userUuid,
      userAccess: userToken.token,
      handoff: "host-already-authoritative",
      username,
    });
  }
  const userToken = await ensureHostToken({ userFirst: true });
  const enterpriseToken = await ensureHostToken();
  const companies = selectableCompanies(
    await opCompanies({ baseUrl: apiClient.baseUrl, token: userToken.token, deviceId }),
  );
  const company = companies.find((item) => item.companyUuid === host.companyUuid);
  if (!company) return null;

  const username = host.username ?? "";
  return await ctx.persistCompanySession({
    userUuid: host.userUuid,
    userAccess: userToken.token,
    handoff: "host-already-authoritative",
    username,
    company,
    enterpriseToken: enterpriseToken.token,
    companies,
  });
}
