/**
 * 个人充值账单：已到账的充值单，消息中心「通知」里一单一行（账单行）。
 *
 * 数据来自 UB 个人订单列表（设计 §3.4 `view=orders&status=paid`，元素同查单，带 `paid_at` /
 * `balance_after` / `debt_offset`），不靠通知推送：没有企业身份时宿主不跑通知同步，个人用户收不到 UB 推送。
 * 关窗后才到账的钱（§3.5）下次拉列表时一样会出现。
 *
 * 已读用本机水位（到账时间毫秒，按账号存），与版本说明的水位同一种做法：点开一条，水位推到它的到账时间，只会前进。
 */
import {
  parseIsoTimeMs,
  parseRechargeOrder,
  RECHARGE_ORDER_STATUS,
  unwrapItem,
  WIRE,
  type RechargeChannel,
} from "./personalRecharge";

export interface RechargeBill {
  orderNo: string;
  amountCents: number;
  currency: string;
  channel: RechargeChannel | null;
  /** 到账时间（epoch 毫秒）。 */
  paidAtMs: number;
  /** 到账后的现金余额（分，可能为负）；服务端没给时为 `null`，详情不显示这一项。 */
  balanceAfterCents: number | null;
  /** 这笔钱先抵掉的欠款（分，正数）；没有抵扣时为 `null`。 */
  debtOffsetCents: number | null;
}

const MS_PER_DAY = 24 * 60 * 60 * 1_000;
const UNREAD_LOOKBACK_DAYS = 7;

/** 本机还没有水位（第一次用、换了电脑）时，只把最近这几天到账的算未读，免得老账单一下子全亮。 */
export const BILL_UNREAD_LOOKBACK_MS = UNREAD_LOOKBACK_DAYS * MS_PER_DAY;

/**
 * 一张已到账的单；不是 `paid` 或缺订单关键字段时返回 `null`。
 * UB 说已付单理应都有 `paid_at`，万一为空就退回下单时间 `created_at`，两个都没有才跳过。
 */
export function parseRechargeBill(value: unknown): RechargeBill | null {
  const order = parseRechargeOrder(value);
  const record = unwrapItem(value);
  if (!order || !record || order.status !== RECHARGE_ORDER_STATUS.PAID) return null;
  const paidAtMs = parseIsoTimeMs(record[WIRE.PAID_AT]) ?? parseIsoTimeMs(record[WIRE.CREATED_AT]);
  if (paidAtMs === null) return null;
  return {
    orderNo: order.orderNo,
    amountCents: order.amountCents,
    currency: order.currency,
    channel: order.channel,
    paidAtMs,
    balanceAfterCents: order.balanceAfterCents,
    debtOffsetCents: order.debtOffsetCents,
  };
}

/**
 * 订单列表 `{items: [...], total, page, page_size}`（也认外面再包一层 `item`）；
 * 没有 `items` 数组时返回 `null`（调用方按服务端异常处理）。解析不了的元素跳过，按到账时间倒序
 * （服务端按下单时间倒序分页，迟到付款的单下单早、到账晚，这里重排）。
 */
export function parseRechargeBills(body: unknown): RechargeBill[] | null {
  const items = unwrapItem(body)?.[WIRE.ITEMS];
  if (!Array.isArray(items)) return null;
  return items
    .map(parseRechargeBill)
    .filter((bill): bill is RechargeBill => bill !== null)
    .sort((a, b) => b.paidAtMs - a.paidAtMs);
}

/** 水位为 `null`（还没拉过）时一律算未读。 */
export function isBillUnread(bill: RechargeBill, watermarkMs: number | null): boolean {
  return watermarkMs === null || bill.paidAtMs > watermarkMs;
}

export function billUnreadCount(
  bills: readonly RechargeBill[],
  watermarkMs: number | null,
): number {
  return bills.filter((bill) => isBillUnread(bill, watermarkMs)).length;
}
