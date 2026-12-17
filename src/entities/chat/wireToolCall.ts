/**
 * 模型原样发出的工具调用（wire call）：下一轮回放给 sidecar 的就是它。
 *
 * sidecar 执行前会改写调用（延迟调用解包、`input` 包装展开、旧工具名换新协议），`tool_start` 的
 * tool / input 是改写后的那份；没收到流式参数时（隐藏工具、插件、不流式发参数的模型）只按它落库，
 * 下一轮回放的 tool_calls 就和轮内发给模型的不同，缓存前缀断开。sidecar 因此在 `tool_start` 上补
 * `wire_name` / `wire_args`，这里存进 tool_call 段的 metadata；段落的 toolName / content（卡片展示）不变。
 *
 * 发给 sidecar 的调用带参数原串 `wire_args`、`args` 置空：`JSON.parse` 会把 `30.0` 变成 `30`、把超过
 * 2^53 的整数舍入、把整数键提到前面，解析后再序列化的字节与模型原样不同。原串由 sidecar 解析。
 */
import type { ChatSegment, HistoryToolCall } from "./types";

export const WIRE_NAME_FRAME_FIELD = "wire_name";
export const WIRE_ARGS_FRAME_FIELD = "wire_args";
export const WIRE_NAME_METADATA_KEY = "wireName";
export const WIRE_ARGS_METADATA_KEY = "wireArgs";

function stringField(source: Record<string, unknown> | undefined, key: string): string {
  const value = source?.[key];
  return typeof value === "string" ? value : "";
}

/** `tool_start` 帧带的原样调用，写进 tool_call 段 metadata；帧上没有时返回 undefined。 */
export function wireCallMetadata(evt: Record<string, unknown>): Record<string, string> | undefined {
  const name = stringField(evt, WIRE_NAME_FRAME_FIELD);
  if (!name) return undefined;
  return {
    [WIRE_NAME_METADATA_KEY]: name,
    [WIRE_ARGS_METADATA_KEY]: stringField(evt, WIRE_ARGS_FRAME_FIELD),
  };
}

/** tool_call 段 → 发给 sidecar 的调用：有原样调用时用它，否则用段落里的名称与参数原文。 */
export function historyToolCall(segment: ChatSegment, id: string): HistoryToolCall {
  const wireName = stringField(segment.metadata, WIRE_NAME_METADATA_KEY);
  const raw = wireName ? stringField(segment.metadata, WIRE_ARGS_METADATA_KEY) : segment.content;
  return {
    id,
    name: wireName || segment.toolName || "",
    args: {},
    ...(raw.trim() ? { wire_args: raw } : {}),
  };
}

/** 同一调用落了多段时合并：后到的非空字段优先。 */
export function mergeHistoryToolCall(
  current: HistoryToolCall,
  incoming: HistoryToolCall,
): HistoryToolCall {
  const wireArgs = incoming.wire_args ?? current.wire_args;
  return {
    id: incoming.id,
    name: incoming.name || current.name,
    args: {},
    ...(wireArgs !== undefined ? { wire_args: wireArgs } : {}),
  };
}

/** 历史预算按发给 sidecar 的参数原串计长；旧形状（只有 args）按序列化后的长度。 */
export function historyToolCallChars(tc: HistoryToolCall): number {
  return typeof tc.wire_args === "string"
    ? tc.wire_args.length
    : JSON.stringify(tc.args ?? {}).length;
}
