import {
  MAX_PLUGIN_BRIDGE_MESSAGE_BYTES,
  MAX_PLUGIN_HOST_SERVICE_MESSAGE_BYTES,
} from "./bridgeConstants";
import { PLUGIN_WORKSPACE_METHOD } from "../../generated/pluginWorkspaceProtocol";

export interface BridgeEnvelope {
  protocol_version: string;
  instance_id: string;
  nonce: string;
  request_id: string;
  method: string;
  params: Record<string, unknown>;
}

/** 核对来源与回包所需的信封身份字段。 */
export type BridgeIdentity = Pick<
  BridgeEnvelope,
  "protocol_version" | "instance_id" | "nonce" | "request_id"
>;

export const BRIDGE_PARSE_STATUS = {
  OK: "ok",
  /** 只是体积超限；身份字段合法，核对可信后应回 PAYLOAD_TOO_LARGE。 */
  TOO_LARGE: "too_large",
  /** 身份字段合法但请求本身畸形；核对可信后应回 INVALID_REQUEST，不让插件的 Promise 挂起。 */
  MALFORMED: "malformed",
  /** 身份字段不合法：无从核对来源，只能静默丢弃。 */
  INVALID: "invalid",
} as const;

/** 畸形请求的原因，原样作为错误 message 回给插件开发者，所以用英文。 */
export const BRIDGE_MALFORMED_REASON = {
  UNSERIALIZABLE:
    "Bridge request cannot be serialized to JSON (cyclic reference, BigInt or similar value)",
  INVALID_METHOD: "Bridge request method must be a string of 3 to 80 characters",
  INVALID_PARAMS: "Bridge request params must be a plain object",
} as const;

export type BridgeMalformedReason =
  (typeof BRIDGE_MALFORMED_REASON)[keyof typeof BRIDGE_MALFORMED_REASON];

const MIN_BRIDGE_METHOD_CHARS = 3;
const MAX_BRIDGE_METHOD_CHARS = 80;

export type BridgeParseResult =
  | { status: typeof BRIDGE_PARSE_STATUS.OK; envelope: BridgeEnvelope }
  | {
      status: typeof BRIDGE_PARSE_STATUS.TOO_LARGE;
      identity: BridgeIdentity;
      limitBytes: number;
    }
  | {
      status: typeof BRIDGE_PARSE_STATUS.MALFORMED;
      identity: BridgeIdentity;
      reason: BridgeMalformedReason;
    }
  | { status: typeof BRIDGE_PARSE_STATUS.INVALID };

const INVALID_RESULT: BridgeParseResult = { status: BRIDGE_PARSE_STATUS.INVALID };

function hasValidIdentity(
  input: Partial<BridgeEnvelope>,
): input is Partial<BridgeEnvelope> & BridgeIdentity {
  return (
    typeof input.protocol_version === "string" &&
    typeof input.instance_id === "string" &&
    typeof input.nonce === "string" &&
    typeof input.request_id === "string" &&
    input.request_id.length >= 8 &&
    input.request_id.length <= 128
  );
}

function malformed(identity: BridgeIdentity, reason: BridgeMalformedReason): BridgeParseResult {
  return { status: BRIDGE_PARSE_STATUS.MALFORMED, identity, reason };
}

/**
 * 解析入站报文并给出原因：身份字段合法、但超限或畸形的报文单独标出，让宿主在核对来源、
 * instance、nonce 之后回具名错误，而不是让插件的 Promise 永远挂起。身份先于序列化检查：
 * 无法序列化的请求只要身份合法，也要能回包。
 */
export function parsePluginBridgeMessage(value: unknown): BridgeParseResult {
  if (!value || typeof value !== "object") return INVALID_RESULT;
  const input = value as Partial<BridgeEnvelope>;
  if (!hasValidIdentity(input)) return INVALID_RESULT;
  const { protocol_version, instance_id, nonce, request_id } = input;
  const identity: BridgeIdentity = { protocol_version, instance_id, nonce, request_id };
  const limit =
    input.method === PLUGIN_WORKSPACE_METHOD.HOST_SERVICE_INVOKE
      ? MAX_PLUGIN_HOST_SERVICE_MESSAGE_BYTES
      : MAX_PLUGIN_BRIDGE_MESSAGE_BYTES;
  let encodedLength: number;
  try {
    encodedLength = JSON.stringify(value).length;
  } catch {
    return malformed(identity, BRIDGE_MALFORMED_REASON.UNSERIALIZABLE);
  }
  if (encodedLength > limit) {
    return { status: BRIDGE_PARSE_STATUS.TOO_LARGE, identity, limitBytes: limit };
  }
  if (
    typeof input.method !== "string" ||
    input.method.length < MIN_BRIDGE_METHOD_CHARS ||
    input.method.length > MAX_BRIDGE_METHOD_CHARS
  ) {
    return malformed(identity, BRIDGE_MALFORMED_REASON.INVALID_METHOD);
  }
  if (!input.params || typeof input.params !== "object" || Array.isArray(input.params)) {
    return malformed(identity, BRIDGE_MALFORMED_REASON.INVALID_PARAMS);
  }
  return { status: BRIDGE_PARSE_STATUS.OK, envelope: input as BridgeEnvelope };
}

/** 只要合法且未超限的信封；超限与畸形一律视为 null。 */
export function parsePluginBridgeEnvelope(value: unknown): BridgeEnvelope | null {
  const parsed = parsePluginBridgeMessage(value);
  return parsed.status === BRIDGE_PARSE_STATUS.OK ? parsed.envelope : null;
}

export function isTrustedPluginBridgeMessage<T extends BridgeIdentity>(
  eventSource: MessageEventSource | null,
  frameWindow: Window | null,
  envelope: T | null,
  session: { instance_id: string; nonce: string },
  bridgeVersion: string,
): envelope is T {
  return (
    eventSource === frameWindow &&
    envelope !== null &&
    envelope.protocol_version === bridgeVersion &&
    envelope.instance_id === session.instance_id &&
    envelope.nonce === session.nonce
  );
}
