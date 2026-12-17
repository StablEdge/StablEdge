import { describe, expect, it } from "vitest";
import {
  billUnreadCount,
  isBillUnread,
  parseRechargeBill,
  parseRechargeBills,
  type RechargeBill,
} from "./rechargeBill";

const PAID_AT = "2026-11-17T09:01:12Z";
const LATER = "2026-11-17T10:00:00Z";

function wireOrder(overrides: Record<string, unknown> = {}) {
  return {
    order_no: "R1",
    channel: "wechat",
    amount: "50.00000000",
    currency: "CNY",
    status: "paid",
    paid_at: PAID_AT,
    balance_after: "45.00000000",
    debt_offset: "5.00000000",
    ...overrides,
  };
}

describe("parseRechargeBill", () => {
  it("reads a paid order with amount, paid time, balance after and debt offset", () => {
    expect(parseRechargeBill(wireOrder())).toEqual({
      orderNo: "R1",
      amountCents: 5_000,
      currency: "CNY",
      channel: "wechat",
      paidAtMs: Date.parse(PAID_AT),
      balanceAfterCents: 4_500,
      debtOffsetCents: 500,
    } satisfies RechargeBill);
  });

  it("treats a zero debt offset as no offset", () => {
    expect(parseRechargeBill(wireOrder({ debt_offset: "0.00000000" }))?.debtOffsetCents).toBeNull();
  });

  it("reads UB timestamps with microseconds, truncated to milliseconds", () => {
    const bill = parseRechargeBill(wireOrder({ paid_at: "2026-11-17T08:15:03.123456Z" }));
    expect(bill?.paidAtMs).toBe(Date.parse("2026-11-17T08:15:03.123Z"));
  });

  it("falls back to created_at when a paid order has no paid_at", () => {
    const createdAt = "2026-11-17T08:00:00.5Z";
    const bill = parseRechargeBill(wireOrder({ paid_at: null, created_at: createdAt }));
    expect(bill?.paidAtMs).toBe(Date.parse(createdAt));
  });

  it("rejects orders that are not paid or have no usable time", () => {
    expect(parseRechargeBill(wireOrder({ status: "pending" }))).toBeNull();
    expect(parseRechargeBill(wireOrder({ paid_at: undefined }))).toBeNull();
    expect(parseRechargeBill(wireOrder({ paid_at: "not a time" }))).toBeNull();
  });
});

describe("parseRechargeBills", () => {
  it("skips bad items and sorts by paid time, newest first", () => {
    const body = {
      items: [
        wireOrder({ order_no: "R1" }),
        wireOrder({ order_no: "R2", paid_at: LATER }),
        wireOrder({ order_no: "R3", status: "expired" }),
        "garbage",
      ],
      total: 4,
      page: 1,
      page_size: 20,
    };
    expect(parseRechargeBills(body)?.map((bill) => bill.orderNo)).toEqual(["R2", "R1"]);
  });

  it("accepts the list wrapped in item and rejects bodies without items", () => {
    expect(parseRechargeBills({ item: { items: [wireOrder()] } })).toHaveLength(1);
    expect(parseRechargeBills({ items: [] })).toEqual([]);
    expect(parseRechargeBills({ total: 0 })).toBeNull();
    expect(parseRechargeBills(null)).toBeNull();
  });
});

describe("bill unread", () => {
  const bills = parseRechargeBills({
    items: [wireOrder({ order_no: "R1" }), wireOrder({ order_no: "R2", paid_at: LATER })],
  }) as RechargeBill[];

  it("counts bills paid after the watermark; a missing watermark counts all", () => {
    expect(billUnreadCount(bills, Date.parse(PAID_AT))).toBe(1);
    expect(billUnreadCount(bills, Date.parse(LATER))).toBe(0);
    expect(billUnreadCount(bills, null)).toBe(2);
    expect(isBillUnread(bills[0], Date.parse(PAID_AT))).toBe(true);
  });
});
