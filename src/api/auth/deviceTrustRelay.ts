/**
 * 受信设备凭证（Q-104）：`login` / `change_password` / `logout` 改由宿主转发。
 *
 * 凭证原值只在宿主进程里：宿主从 keyring 读出、注入 `X-Device-Trust`、从登录 / 改密响应里
 * 取出新凭证写回 keyring，交回前端的 body 已剔除 `device_trust_token` / `device_trust_expires_at`。
 * 前端因此既不读也不存凭证，这里只把宿主的转发结果还原成与直连时同样的
 * 「状态码 + body + 两个响应头」，后续解包、改密上报与日志仍由 `userBackend.ts::callOp` 统一处理。
 */
import type { DeviceTrustOp, JsonValue } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { UserBackendError } from "./userBackendError";

export type { DeviceTrustOp };

/** 经宿主转发的 op（契约 §4：只有前两个带凭证；`logout` 要按是否全部登出决定删不删本机凭证）。 */
const DEVICE_TRUST_OPS: ReadonlySet<string> = new Set<DeviceTrustOp>([
  "login",
  "change_password",
  "logout",
]);

export function isDeviceTrustOp(op: string): op is DeviceTrustOp {
  return DEVICE_TRUST_OPS.has(op);
}

/** 网络层失败（没走到服务端）的业务码与 HTTP 状态：与直连 fetch 抛错时同一组值，上层走退避。 */
const NETWORK_FAILURE_CODE = 0;
const NETWORK_FAILURE_STATUS = 0;

/** 转发所需的调用上下文（与 `userBackend.ts::OpContext` 结构兼容）。 */
export interface DeviceTrustRelayContext {
  baseUrl: string;
  token?: string | null;
  deviceId?: string | null;
  /** 当前账号；缺省时宿主取已安装会话的账号（改密 / 全部登出定位凭证用）。 */
  userUuid?: string | null;
}

/** 一次 op 调用的原始结果，直连与宿主转发同形。 */
export interface UserBackendOpResponse {
  status: number;
  body: unknown;
  retryAfter: string | null;
  requestId: string;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 请宿主转发一次 op。网络失败（含命令本身调用失败）抛 `UserBackendError(0, 0, …)`，
 * 与直连时 fetch 抛错的形状一致；其余结果原样交回，由调用方按包络解包。
 */
export async function relayDeviceTrustOp(
  op: DeviceTrustOp,
  payload: Record<string, JsonValue>,
  ctx: DeviceTrustRelayContext,
): Promise<UserBackendOpResponse> {
  const response = await invokeCmd(CMD.CREDENTIAL_DEVICE_TRUST_OP, {
    request: {
      baseUrl: ctx.baseUrl,
      op,
      payload,
      token: ctx.token ?? null,
      deviceId: ctx.deviceId ?? null,
      userUuid: ctx.userUuid ?? null,
    },
  }).catch((error: unknown) => {
    throw new UserBackendError(NETWORK_FAILURE_CODE, NETWORK_FAILURE_STATUS, errorText(error));
  });
  if (response.networkError !== null) {
    throw new UserBackendError(NETWORK_FAILURE_CODE, NETWORK_FAILURE_STATUS, response.networkError);
  }
  return {
    status: response.httpStatus,
    body: response.body,
    retryAfter: response.retryAfter,
    requestId: response.requestId ?? "",
  };
}
