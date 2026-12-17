/**
 * 打开着的对话的明细帧（窗口投影；协议见 bridgeTurns.ts 顶部注释）：
 * - 分页打开的设备收 `conversation.turn`（最后一轮整轮替换）；
 * - 旧手机收最近几轮的 `conversation.messages`；
 * 两种都只发给打开着这条对话的在线设备，不再广播；`conversation.close` 之后这台不再收。
 * 流式增量 `conversation.append` 不在这里，仍由桥广播（bridgeAppend.ts）。
 */
import { rememberWhenDelivered } from "./bridgeAppend";
import type { WindowPushKind } from "./bridgePushKinds";
import { isViewed } from "./bridgeThinking";
import {
  closePaged,
  legacyViewers,
  markOpened,
  recentTurnsWindow,
  resetTurnsForTest,
  turnFrames,
} from "./bridgeTurns";
import { findThread, isBusy, messagesKey, segmentsOf, summaryOf } from "./bridgeView";

/** 桥借给这里的状态：在线名单、跟踪表，以及「盖上 cursor 推给这一台」。 */
export type DetailPort = {
  online: ReadonlySet<string>;
  /** 对话 → 上次推明细时的消息指纹（`messagesKey`）。 */
  watched: Map<string, string>;
  /** resolve 送达份数，推失败为 0。 */
  send: (deviceId: string, kind: WindowPushKind, body: Record<string, unknown>) => Promise<number>;
};

/** 旧手机整窗：只推给 `deviceIds`；没人看也记下指纹，免得每次 flush 都当成有变化。 */
export function pushMessages(
  port: DetailPort,
  deviceIds: readonly string[],
  threadId: string,
): void {
  const thread = findThread(threadId);
  if (!thread) return;
  port.watched.set(threadId, messagesKey(threadId));
  if (deviceIds.length === 0) return;
  // more_on_desktop：最近几轮以前还有内容，或更早的消息因条数 / 字节预算没带上。
  const { messages, more } = recentTurnsWindow(segmentsOf(threadId));
  const conversation = summaryOf(thread);
  const sends = deviceIds.map((deviceId) =>
    port.send(deviceId, "conversation.messages", {
      conversation_id: threadId,
      conversation,
      messages,
      more_on_desktop: more,
    }),
  );
  rememberWhenDelivered(threadId, messages, sends);
}

/**
 * 分页设备：最后一轮整轮替换，各推一帧；送达后最后一条才记给增量，之后变长走 `conversation.append`。
 */
function pushTurn(port: DetailPort, threadId: string): void {
  const frames = turnFrames(threadId, segmentsOf(threadId), isBusy(threadId), port.online);
  const sends = frames.map(({ deviceId, body }) => port.send(deviceId, "conversation.turn", body));
  if (frames[0]) rememberWhenDelivered(threadId, frames[0].body.turn.messages, sends);
}

/** flush 时这条对话的消息指纹变了或刚停下：分页设备推这一轮，旧手机推整窗。 */
export function pushDetail(port: DetailPort, threadId: string): void {
  pushTurn(port, threadId);
  pushMessages(port, legacyViewers(threadId, port.online), threadId);
}

/**
 * `conversation.open`（调用方已登记在看）：带 `paged` 只记下分页、开始跟踪，不推整窗，首屏由手机
 * 自己发 `conversation.outline` / `conversation.turns` 向宿主要；重复打开只刷新记录。不带照旧推整窗。
 */
export function openDetail(
  port: DetailPort,
  deviceId: string,
  threadId: string,
  paged: boolean,
): void {
  markOpened(deviceId, threadId, paged, segmentsOf(threadId));
  if (!paged) pushMessages(port, [deviceId], threadId);
  else if (!port.watched.has(threadId)) port.watched.set(threadId, messagesKey(threadId));
}

/** `conversation.close`（调用方已清掉在看）：清分页记录；没有设备再看就不再跟踪，关掉的对话不再收明细。 */
export function closeDetail(port: DetailPort, deviceId: string, threadId: string): void {
  closePaged(deviceId, threadId);
  if (!isViewed(threadId)) port.watched.delete(threadId);
}

export function resetDetailForTest(): void {
  resetTurnsForTest();
}
