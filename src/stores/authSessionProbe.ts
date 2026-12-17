import { apiClient } from "../api/client";
import {
  isPasswordChangedError,
  SESSION_END_REASON,
  type SessionEndReason,
} from "../api/auth/passwordChanged";
import {
  opCompanies,
  opRefresh,
  UserBackendError,
  type CompanyContext,
} from "../api/auth/userBackend";
import { tAuth } from "../i18n/t";

/** 失效结论；他处改密（401 / 4221 + PASSWORD_CHANGED）时带 `reason`，登录页提示「密码已修改」。 */
export interface InvalidProbe {
  kind: "invalid";
  reason?: SessionEndReason;
}

export const PROBE_PASSWORD_CHANGE_REQUIRED = "password_change_required";

/**
 * 强制改密（Q-91，403 + 4223）：会话有效但只能先改密。`rotated` 为真表示探测时已用 keyring 里的 RT
 * 轮转过，keyring 那份已作废。
 */
export interface PasswordChangeRequiredProbe {
  kind: typeof PROBE_PASSWORD_CHANGE_REQUIRED;
  accessToken: string;
  refreshToken: string | null;
  rotated: boolean;
}

function passwordChangeRequired(
  error: unknown,
  accessToken: string,
  refreshToken: string | null,
  rotated: boolean,
): PasswordChangeRequiredProbe | null {
  return error instanceof UserBackendError && error.isPasswordChangeRequired
    ? { kind: PROBE_PASSWORD_CHANGE_REQUIRED, accessToken, refreshToken, rotated }
    : null;
}

function invalid(error?: unknown): InvalidProbe {
  return isPasswordChangedError(error)
    ? { kind: "invalid", reason: SESSION_END_REASON.PASSWORD_CHANGED }
    : { kind: "invalid" };
}

export async function probeRestoredSession(
  accessToken: string,
  refreshToken: string | null,
  deviceId: string,
): Promise<
  | {
      kind: "valid";
      accessToken: string;
      refreshToken: string | null;
      companies: CompanyContext[];
    }
  | InvalidProbe
  | PasswordChangeRequiredProbe
  | { kind: "transient"; message: string }
> {
  let nextAccess = accessToken;
  let nextRefresh = refreshToken;
  try {
    const companies = await opCompanies({
      baseUrl: apiClient.baseUrl,
      token: nextAccess,
      deviceId,
    });
    return { kind: "valid", accessToken: nextAccess, refreshToken: nextRefresh, companies };
  } catch (e) {
    const required = passwordChangeRequired(e, nextAccess, nextRefresh, false);
    if (required) return required;
    if (
      !(e instanceof UserBackendError) ||
      (e.code !== 0 && e.httpStatus < 500 && e.httpStatus !== 401)
    ) {
      return invalid(e);
    }
    if (e.code === 0 || e.httpStatus >= 500) {
      return { kind: "transient", message: tAuth("error.serverUnavailable") };
    }
    // 访问令牌因改密被撤销：同一账号的 refresh 也已作废，不必再撞一次 4221。
    if (isPasswordChangedError(e)) return invalid(e);
  }

  if (!nextRefresh) return invalid();
  try {
    const refreshed = await opRefresh(nextRefresh, {
      baseUrl: apiClient.baseUrl,
      deviceId,
    });
    nextAccess = refreshed.accessToken;
    nextRefresh = refreshed.refreshToken;
    const companies = await opCompanies({
      baseUrl: apiClient.baseUrl,
      token: nextAccess,
      deviceId,
    });
    return { kind: "valid", accessToken: nextAccess, refreshToken: nextRefresh, companies };
  } catch (e) {
    const required = passwordChangeRequired(
      e,
      nextAccess,
      nextRefresh,
      nextRefresh !== refreshToken,
    );
    if (required) return required;
    if (
      e instanceof UserBackendError &&
      (e.code === 0 || e.httpStatus >= 500 || e.httpStatus === 0)
    ) {
      return { kind: "transient", message: tAuth("error.serverUnavailable") };
    }
    return invalid(e);
  }
}
