/**
 * 轮中送达（`midround_delivery_applied`）的帧解析与段约定。帧与段标记的结构来自协议真相源
 * `protocol/agent-v1/midround-delivery.schema.json`（codegen 生成 `generated/midRoundDeliveryProtocol`）。
 *
 * 后台子代理结论 / 提问在本轮还没结束时注入上下文：前端把它写成一条系统轮用户段，
 * metadata 带 `systemOrigin`（界面画成提示条）与 `midRoundDelivery`（标「轮中送达」、去重）；
 * 模型实际看到的全文由流处理经 `streamDefinition.withUserModelText` 另存，下一轮重建历史原样回放。
 * 本模块只管展示与去重，不读写模型全文（`definitionVisibility` 守护）。回合编号与插话共用
 * `${root}-steer-N` / `${root}-run-N`，落库顺序与模型看到的一致：工具结果 → 送达 → 回答。
 *
 * 跨对话插话（`system_origin=peer_message`）带信件视图 `peer_messages`，写进段 metadata 的
 * `peerMessages`，与排队送达的来信轮同一个键：气泡、问题来源、移动端都按来信画。
 */
import {
  MID_ROUND_DELIVERY_EVENT,
  MID_ROUND_DELIVERY_ORIGIN,
  MID_ROUND_DELIVERY_SCHEMA_VERSION,
  type MidRoundDelivery,
  type MidRoundDeliveryLedger,
  type MidRoundDeliveryMarker,
  type MidRoundDeliveryOrigin,
  type MidRoundPeerMessage,
} from "../../generated/midRoundDeliveryProtocol";
import type { ChatSegment } from "./segmentTypes";

/** 轮中送达段 metadata 的键：值为协议的 `MidRoundDeliveryMarker`。 */
export const MID_ROUND_DELIVERY_METADATA_KEY = "midRoundDelivery";
/** 段上的来源键，与轮末唤醒轮、来信等系统轮同口径（`userSegmentProjection` 据此判系统轮）。 */
const SYSTEM_ORIGIN_METADATA_KEY = "systemOrigin";
/** 来信列表的段 metadata 键，与排队送达的来信轮（`sendTypes.peerMessages`）一致。 */
const PEER_MESSAGES_METADATA_KEY = "peerMessages";

const ORIGINS: ReadonlySet<string> = new Set(Object.values(MID_ROUND_DELIVERY_ORIGIN));

function plainObject(raw: unknown): Record<string, unknown> | undefined {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : undefined;
}

function stringOf(raw: unknown): string {
  return typeof raw === "string" ? raw : "";
}

function stringList(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string" && !!id) : [];
}

function isOrigin(raw: unknown): raw is MidRoundDeliveryOrigin {
  return typeof raw === "string" && ORIGINS.has(raw);
}

function isPeerMessage(raw: unknown): raw is MidRoundPeerMessage {
  const record = plainObject(raw);
  return (
    !!record &&
    !!stringOf(record.id) &&
    !!stringOf(record.from_thread_id) &&
    typeof record.body === "string" &&
    (record.in_reply_to == null || typeof record.in_reply_to === "string")
  );
}

/** 只有来信插话带信件视图；形状不对的逐条丢掉。 */
function peerMessagesOf(raw: unknown): MidRoundPeerMessage[] {
  return Array.isArray(raw) ? raw.filter(isPeerMessage) : [];
}

/** 解析帧；版本不符、缺必填字段或来源未知时返回 null（不落段）。 */
export function parseMidRoundDelivery(raw: unknown): MidRoundDelivery | null {
  const record = plainObject(raw);
  if (!record || record.schema_version !== MID_ROUND_DELIVERY_SCHEMA_VERSION) return null;
  const deliveryId = stringOf(record.delivery_id);
  const content = stringOf(record.content);
  const modelText = stringOf(record.model_content);
  if (!deliveryId || !content || !modelText || !isOrigin(record.system_origin)) return null;
  const delivery: MidRoundDelivery = {
    schema_version: MID_ROUND_DELIVERY_SCHEMA_VERSION,
    type: MID_ROUND_DELIVERY_EVENT.MIDROUND_DELIVERY_APPLIED,
    delivery_id: deliveryId,
    system_origin: record.system_origin,
    content,
    model_content: modelText,
    worker_ids: stringList(record.worker_ids),
  };
  if (record.system_origin !== MID_ROUND_DELIVERY_ORIGIN.PEER_MESSAGE) return delivery;
  const peerMessages = peerMessagesOf(record.peer_messages);
  // 来信插话没有信件视图就画不出来源，当作坏帧。
  return peerMessages.length > 0 ? { ...delivery, peer_messages: peerMessages } : null;
}

/**
 * 收尾帧（done / error，含宿主断流 / 停止时合成的）里本条流已注入的轮中送达清单字段
 * （协议 `MidRoundDeliveryLedger`）。
 */
export const MID_ROUND_LEDGER_FIELD = "midround_deliveries" satisfies keyof MidRoundDeliveryLedger;

/** 解析收尾帧的送达清单：逐条校验，不合法的跳过，同一 `delivery_id` 只留第一条。 */
export function parseMidRoundDeliveryLedger(evt: Record<string, unknown>): MidRoundDelivery[] {
  const raw = evt[MID_ROUND_LEDGER_FIELD];
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const deliveries: MidRoundDelivery[] = [];
  for (const item of raw) {
    const delivery = parseMidRoundDelivery(item);
    if (!delivery || seen.has(delivery.delivery_id)) continue;
    seen.add(delivery.delivery_id);
    deliveries.push(delivery);
  }
  return deliveries;
}

/** 段上的轮中送达标记；不是轮中送达段时为 null。 */
export function midRoundDeliveryOf(
  segment: Pick<ChatSegment, "metadata">,
): MidRoundDeliveryMarker | null {
  const marker = plainObject(segment.metadata?.[MID_ROUND_DELIVERY_METADATA_KEY]);
  const deliveryId = stringOf(marker?.delivery_id);
  return marker && deliveryId
    ? { delivery_id: deliveryId, worker_ids: stringList(marker.worker_ids) }
    : null;
}

export function hasMidRoundDeliverySegment(
  segments: readonly ChatSegment[],
  deliveryId: string,
): boolean {
  return segments.some((segment) => midRoundDeliveryOf(segment)?.delivery_id === deliveryId);
}

/** 轮中送达段的展示 metadata：来源与送达标记（模型全文由流处理另行写入）。 */
export function midRoundDeliveryMetadata(delivery: MidRoundDelivery): Record<string, unknown> {
  const marker: MidRoundDeliveryMarker = {
    delivery_id: delivery.delivery_id,
    worker_ids: delivery.worker_ids,
  };
  const metadata: Record<string, unknown> = {
    [SYSTEM_ORIGIN_METADATA_KEY]: delivery.system_origin,
    [MID_ROUND_DELIVERY_METADATA_KEY]: marker,
  };
  if (delivery.peer_messages?.length) {
    metadata[PEER_MESSAGES_METADATA_KEY] = delivery.peer_messages;
  }
  return metadata;
}
