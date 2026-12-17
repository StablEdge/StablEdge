/** `conversation` 工具 send / reply / create 调用的解析：目标对话、是否失败、错误码、目标项目。 */
import { TOOL_NAME_CONVERSATION } from "../../components/Chat/constants";
import {
  PEER_DELIVERY,
  PEER_STEER_RESULT,
  PEER_TOOL_ACTION,
  PEER_TOOL_ERROR_CODES,
  type PeerSteerResult,
  type PeerToolAction,
  type PeerToolErrorCode,
} from "./constants";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function parseJson(text: string | undefined): Record<string, unknown> | null {
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

const stringField = (record: Record<string, unknown> | null, key: string): string => {
  const value = record?.[key];
  return typeof value === "string" ? value : "";
};

function peerAction(input: string): PeerToolAction | null {
  const action = stringField(parseJson(input), "action");
  if (
    action === PEER_TOOL_ACTION.SEND ||
    action === PEER_TOOL_ACTION.REPLY ||
    action === PEER_TOOL_ACTION.CREATE
  ) {
    return action;
  }
  return null;
}

export function isPeerToolCall(toolName: string, input: string): boolean {
  return toolName === TOOL_NAME_CONVERSATION && peerAction(input) !== null;
}

export interface PeerToolSummary {
  action: PeerToolAction;
  /** 目标对话；reply 在结果回来前不知道目标，create 在结果回来前只知道标题。 */
  targetThreadId: string;
  /** 新建对话的标题（只对 create 有值）；目标对话还没出现在列表时用它当名字。 */
  title: string;
  /** 结果里 `ok:false` 时的错误码；成功或尚未返回为 `null`。 */
  errorCode: string | null;
  /** 已知错误码（有专门文案）。 */
  knownError: PeerToolErrorCode | null;
  /** create 成功且新对话不在发起对话的项目（含项目 ↔ 全局）。 */
  crossProject: boolean;
  /** 新对话所在项目名；全局或未知为空串。 */
  workspaceName: string;
  /** 新对话是全局对话（结果里 `workspace_uuid` 为 null）。 */
  targetGlobal: boolean;
  /** 请求了插话且已发出时的结果；普通排队、失败或结果未回为 `null`。 */
  steer: PeerSteerResult | null;
}

/** 只看回执：实际投递为 steer 就是插进去了，请求 steer 却回执 queue 就是回落。 */
function steerResult(
  args: Record<string, unknown> | null,
  result: Record<string, unknown> | null,
): PeerSteerResult | null {
  if (result?.ok !== true || stringField(args, "delivery") !== PEER_DELIVERY.STEER) return null;
  return stringField(result, "delivery") === PEER_DELIVERY.STEER
    ? PEER_STEER_RESULT.STEERED
    : PEER_STEER_RESULT.QUEUED;
}

const KNOWN_CODES: ReadonlySet<string> = new Set(PEER_TOOL_ERROR_CODES);

/**
 * 确认门拦下的调用（如 create 被拒 / 超时）没有执行工具，结果是文本 `Error: <code>: …`
 * 而不是 JSON；只认小写下划线或大写下划线的 code，避免把任意报错前缀当 code。
 */
const GATE_ERROR_RE = /^Error:\s*([A-Za-z][A-Za-z0-9_]*):/;

function gateErrorCode(output: string | undefined): string | null {
  const match = output ? GATE_ERROR_RE.exec(output.trimStart()) : null;
  return match ? match[1] : null;
}
const isKnownCode = (code: string): code is PeerToolErrorCode => KNOWN_CODES.has(code);

/** send 的目标取入参 `thread_id`；reply 取结果里的 `to_thread_id`；create 取结果里的新对话。 */
export function summarizePeerTool(input: string, output?: string): PeerToolSummary | null {
  const action = peerAction(input);
  if (!action) return null;
  const args = parseJson(input);
  const result = parseJson(output);
  const targetThreadId =
    stringField(result, "to_thread_id") ||
    stringField(result, "thread_id") ||
    (action === PEER_TOOL_ACTION.SEND ? stringField(args, "thread_id") : "");
  let errorCode: string | null = null;
  if (result?.ok === false) {
    errorCode = stringField(isRecord(result.error) ? result.error : null, "code") || "";
  } else if (!result) {
    errorCode = gateErrorCode(output);
  }
  const created = action === PEER_TOOL_ACTION.CREATE && result?.ok === true;
  return {
    action,
    targetThreadId,
    title: action === PEER_TOOL_ACTION.CREATE ? stringField(args, "title") : "",
    errorCode,
    knownError: errorCode && isKnownCode(errorCode) ? errorCode : null,
    crossProject: created && result.cross_project === true,
    workspaceName: created ? stringField(result, "workspace_name") : "",
    targetGlobal: created && result.workspace_uuid === null,
    steer: action === PEER_TOOL_ACTION.CREATE ? null : steerResult(args, result),
  };
}
