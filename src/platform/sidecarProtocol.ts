/**
 * sidecar JSON 响应的信封校验（前端空值审查 B3）。原来 2xx 但不是 JSON 时返回 `undefined`
 * 冒充数据、`JSON.parse` 出 null 时 `"success" in json` 直接抛 TypeError、缺 `data` 时把
 * undefined 交给调用方；现在一律抛带原因的 `SidecarProtocolError`，调用方按普通失败处理。
 */

export const SIDECAR_PROTOCOL_ERROR_CODE = "sidecar_protocol_error";

export const SIDECAR_PROTOCOL_REASON = {
  /** 2xx 且有内容，但 Content-Type 不是 JSON。 */
  NOT_JSON: "not_json",
  /** Content-Type 是 JSON，但 body 解析失败。 */
  INVALID_JSON: "invalid_json",
  /** 解析出来不是对象（null、数组、字符串……）。 */
  NOT_OBJECT: "not_object",
  /** `success: true` 但没有 `data` 字段。 */
  MISSING_DATA: "missing_data",
} as const;

export type SidecarProtocolReason =
  (typeof SIDECAR_PROTOCOL_REASON)[keyof typeof SIDECAR_PROTOCOL_REASON];

const HTTP_NO_CONTENT = 204;

export class SidecarProtocolError extends Error {
  readonly code = SIDECAR_PROTOCOL_ERROR_CODE;
  readonly status: number;
  readonly reason: SidecarProtocolReason;

  constructor(status: number, reason: SidecarProtocolReason) {
    super(`Sidecar protocol error: ${reason} (HTTP ${status})`);
    this.name = "SidecarProtocolError";
    this.status = status;
    this.reason = reason;
  }
}

function isSuccessStatus(status: number): boolean {
  return status >= 200 && status < 300;
}

/** 非 JSON 的 2xx：只有 204 或空 body 算「无内容」返回 undefined，其余抛协议错误。 */
export function expectSidecarNoContent(status: number, body: string | undefined): undefined {
  if (status === HTTP_NO_CONTENT || !body?.trim()) return undefined;
  throw new SidecarProtocolError(status, SIDECAR_PROTOCOL_REASON.NOT_JSON);
}

/**
 * 解析 JSON body 并保证是对象。2xx 时解析失败 / 不是对象 / `success: true` 缺 `data` 都抛
 * `SidecarProtocolError`；非 2xx 时解析不出对象就返回 `{}`，由调用方按 HTTP 状态抛 `SidecarHttpError`。
 */
export function readSidecarEnvelope(status: number, body: string): Record<string, unknown> {
  const ok = isSuccessStatus(status);
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    if (ok) throw new SidecarProtocolError(status, SIDECAR_PROTOCOL_REASON.INVALID_JSON);
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    if (ok) throw new SidecarProtocolError(status, SIDECAR_PROTOCOL_REASON.NOT_OBJECT);
    return {};
  }
  const envelope = parsed as Record<string, unknown>;
  if (ok && envelope.success === true && !("data" in envelope)) {
    throw new SidecarProtocolError(status, SIDECAR_PROTOCOL_REASON.MISSING_DATA);
  }
  return envelope;
}
