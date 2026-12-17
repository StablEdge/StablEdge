/** 知识库请求（§6.18）的登录判断与错误映射：云端错误 → 手机回执码。 */
import type { MobileAck } from "../../api/mobile";
import { authManager } from "../../api/auth";
import { classifyStorageError } from "../../api/storageErrors";
import { ACK, fail } from "./bridgeAck";

const SIGNED_OUT_MESSAGE = "电脑上没有登录云端账号";
/** 知识库专用回执码：同名或版本冲突、超过大小或容量。 */
export const KB_CONFLICT = "conflict";
export const KB_TOO_LARGE = "too_large";

export const KB_SIGNED_OUT = (): MobileAck => fail(ACK.DESKTOP_UNAVAILABLE, SIGNED_OUT_MESSAGE);

export function kbSignedIn(): boolean {
  return Boolean(authManager.baseUrl && authManager.getToken());
}

export function kbFailure(error: unknown): MobileAck {
  switch (classifyStorageError(error)) {
    case "unauthorized":
    case "enterprise_unauthorized":
    case "route_unavailable":
      return KB_SIGNED_OUT();
    case "forbidden":
    case "real_name_required":
      return fail(ACK.FORBIDDEN, error instanceof Error ? error.message : undefined);
    case "not_found":
      return fail(ACK.NOT_FOUND);
    case "conflict":
    case "version_conflict":
    case "name_conflict":
      return fail(KB_CONFLICT, error instanceof Error ? error.message : undefined);
    case "quota":
    case "file_too_large":
    case "too_many_parts":
      return fail(KB_TOO_LARGE, error instanceof Error ? error.message : undefined);
    case "empty_file":
    case "validation":
      return fail(ACK.BAD_REQUEST, error instanceof Error ? error.message : undefined);
    case "network":
    case "provider":
      return fail(ACK.DESKTOP_UNAVAILABLE, "云端暂时无法访问");
    default:
      return fail(ACK.INTERNAL, error instanceof Error ? error.message : undefined);
  }
}
