/**
 * 手机随行：`message.send` 引用别的对话（docs/手机随行配对方案.md §6.12「引用到新对话」）。
 *
 * 手机带来的是对话 id，这里换成桌面输入框同款的正文标记 `<conversation:["标题","id"]>`，
 * 发出去的效果和在桌面侧栏点「引用到新对话」、或把对话拖进输入框一样。
 */
import { resolveThreadDisplayTitle } from "../../stores/chatActions/threadTitle";
import {
  buildContextReference,
  serializeContextRefMarker,
} from "../../components/Chat/chatInput/contextReference";
import { str, type Body } from "./bridgeAck";
import { findThread } from "./bridgeView";

/** 一条消息最多引用几个对话（手机输入框上方的托盘最多放 3 个）。 */
export const MAX_QUOTES = 3;

/** `message.send` 的 `quote_conversation_id`：与侧栏「引用到新对话」同一个正文标记。没带为 ""，对话不存在为 null。 */
export function quoteMarker(raw: unknown): string | null {
  const id = str(raw);
  if (!id) return "";
  const thread = findThread(id);
  if (!thread) return null;
  const ref = buildContextReference({
    kind: "conversation",
    title: resolveThreadDisplayTitle(thread.title),
    target: id,
  });
  return ref ? serializeContextRefMarker(ref) : null;
}

/**
 * 引用标记：新手机带 `quote_conversation_ids`（最多 3 个，去重），旧手机只带 `quote_conversation_id`。
 * 多个标记用空格连成一行（和桌面输入框里连着拖进几个对话一样）；任一个对话不存在为 null。
 */
export function quoteMarkers(body: Body): { marker: string; count: number } | null {
  const raw: unknown[] = Array.isArray(body.quote_conversation_ids)
    ? body.quote_conversation_ids
    : [body.quote_conversation_id];
  const ids = [...new Set(raw.map(str).filter(Boolean))].slice(0, MAX_QUOTES);
  const markers: string[] = [];
  for (const id of ids) {
    const marker = quoteMarker(id);
    if (!marker) return null;
    markers.push(marker);
  }
  return { marker: markers.join(" "), count: markers.length };
}
