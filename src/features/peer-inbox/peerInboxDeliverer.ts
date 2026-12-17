/**
 * 跨对话来信投递：Host 记下某条对话有待投递的 peer 消息（`PEER_INBOX_CHANGED`）后，由应当投递的
 * 窗口认领、以 `systemOrigin=peer_message` 发一轮，Host 登记这一轮流后结算为已送达。
 *
 * - 对话正忙（在答、在切模式，或 Host 上上一轮还在收尾）时不认领：等它跑完再投，来信不插队。
 * - 认领只是租约：认领后对话又忙起来、发送被拒或迟迟没发出，就释放认领，消息留给下一次，不会丢。
 *   送达以 Host 登记了这一轮流为准；撞上 Host 仍在收尾的上一轮时短退避重投，不算失败。
 * - 同一对话只有一条串行循环；循环在跑时又来的触发记成 rearm，退出后再看一次。
 * - 连续投递失败超过上限就停下（parked），不再被 Host 的变更事件反复唤起——释放认领本身也会发事件；
 *   等对话下一次忙转闲、模型目录变为 ready 或窗口重载时再试。
 * - 模型目录未就绪（启动期凭据租约还没装好）时的拒发是软拒绝，按忙退避、不计失败；目录一变为
 *   ready 就补投一次。
 *
 * 循环骨架与发送助手见 `deliveryLoop.ts`（问题表回答回传共用）。
 */
import { CMD } from "../../platform/commands";
import { EVENT } from "../../platform/events";
import { invokeCmd } from "../../platform/invoke";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import type { PeerInboxClaim } from "../../generated/commands";
import { adoptThreadModel } from "./threadModel";
import { PEER_BODY_SEPARATOR, SYSTEM_ORIGIN_PEER_MESSAGE } from "./constants";
import {
  createDeliveryLoop,
  DELIVERY_OUTCOME,
  type DeliveryOutcome,
  outcomeOf,
  sendSystemTurn,
  settleWithRetry,
  SYSTEM_TURN_BUSY,
  type SystemTurnResult,
  threadOrHostBusy,
} from "./deliveryLoop";
import { onModelCatalogReady } from "./catalogWatch";
import { onThreadsBecameIdle } from "./idleWatch";

const LABEL = "peer inbox";

/**
 * 发出来信轮。展示正文用信件原文，发给模型的是 Host 给的 `content`（sidecar 回传后存进
 * segment metadata 的模型正文字段，历史重建不受展示正文影响）。
 */
function sendPeerTurn(threadId: string, claim: PeerInboxClaim): Promise<SystemTurnResult> {
  return sendSystemTurn(threadId, {
    content: claim.content,
    displayContent: claim.messages.map((message) => message.body).join(PEER_BODY_SEPARATOR),
    peerMessages: claim.messages,
    systemOrigin: SYSTEM_ORIGIN_PEER_MESSAGE,
  });
}

/** 投递一次；返回 `null` 表示没有可投的信，否则是这次认领的结果。 */
async function deliverOnce(threadId: string): Promise<DeliveryOutcome | null> {
  const claim = await invokeCmd(CMD.PEER_INBOX_CLAIM, { threadId });
  if (!claim?.claim_id || claim.messages.length === 0) return null;
  // 先于 `sendPeerTurn` 读模型：首信用对话自己记住的模型与强度，不管是哪个窗口认领的。
  adoptThreadModel(threadId, claim.thread_model_key, claim.thread_reasoning_effort);
  // 认领返回前用户可能抢先开了一轮，或 Host 上上一轮还没收尾：此时发会被拒，直接释放。
  const result = (await threadOrHostBusy(threadId))
    ? SYSTEM_TURN_BUSY
    : await sendPeerTurn(threadId, claim);
  const outcome = outcomeOf(result);
  const delivered = outcome === DELIVERY_OUTCOME.DELIVERED;
  await settleWithRetry(LABEL, () =>
    invokeCmd(CMD.PEER_INBOX_SETTLE, { threadId, claimId: claim.claim_id, delivered }),
  );
  return outcome;
}

const loop = createDeliveryLoop(LABEL, deliverOnce);

/**
 * 确保该对话有一条投递循环；已在跑时记一次 rearm。`force` 用于忙转闲 / 启动补投，
 * 会解除因连续失败而停下的状态。
 */
export function ensurePeerDelivery(threadId: string, force = false): void {
  loop.ensure(threadId, force);
}

async function deliverPending(): Promise<void> {
  try {
    const threadIds = await invokeCmd(CMD.PEER_INBOX_PENDING);
    for (const threadId of threadIds) ensurePeerDelivery(threadId, true);
  } catch (error) {
    logger.warn("peer inbox pending failed:", error);
  }
}

/** 订阅来信事件、启动时补投，并在对话忙转闲、模型目录变为 ready 时补看一次。返回清理函数。 */
export function installPeerInboxDeliverer(): () => void {
  const off = listenHostEvent(EVENT.HOST.PEER_INBOX_CHANGED, (event) => {
    ensurePeerDelivery(event.payload.thread_id);
  });
  void deliverPending();
  const unsubscribe = onThreadsBecameIdle((threadIds) => {
    for (const threadId of threadIds) {
      if (loop.isParked(threadId)) ensurePeerDelivery(threadId, true);
    }
    // 忙时到达的信只发了事件、没被认领；由 Host 列出本窗口该投的对话，别的对话的信也一并补上。
    void deliverPending();
  });
  const offCatalog = onModelCatalogReady(() => void deliverPending());
  return () => {
    offCatalog();
    unsubscribe();
    void off.then((unlisten) => unlisten());
  };
}

export function resetPeerInboxForTests(): void {
  loop.reset();
}
