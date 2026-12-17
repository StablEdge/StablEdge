import { describe, expect, it } from "vitest";

import { centsToDecimal, formatMoney, parseAmountInput, parseCents } from "./money";
import {
  needsRealName,
  parseRechargeConfig,
  parseRechargeOrder,
  parseWallet,
  RECHARGE_ORDER_STATUS,
  shortOrderNo,
} from "./personalRecharge";

describe("money", () => {
  it("服务端金额字符串 → 分，第三位小数四舍五入", () => {
    expect(parseCents("62.30")).toBe(6230);
    expect(parseCents("50.00000000")).toBe(5000);
    expect(parseCents("5")).toBe(500);
    expect(parseCents("-0.08007740")).toBe(-8);
    // 不足半分的欠款收成 +0，否则 Intl 会显示「-¥0.00」。
    expect(Object.is(parseCents("-0.00032400"), 0)).toBe(true);
    expect(Object.is(parseCents(-0.001), 0)).toBe(true);
    expect(parseCents("0.005")).toBe(1);
    expect(parseCents(12.5)).toBe(1250);
    // Python Decimal 把 0 写成 "0E-8"（DAB 6e8fdec）。
    expect(parseCents("0E-8")).toBe(0);
    expect(parseCents("1.5E+1")).toBe(1500);
    expect(parseCents("abc")).toBeNull();
    expect(parseCents(null)).toBeNull();
  });

  it("分 → 下单用的十进制字符串", () => {
    expect(centsToDecimal(5000)).toBe("50.00");
    expect(centsToDecimal(8801)).toBe("88.01");
    expect(centsToDecimal(-8)).toBe("-0.08");
  });

  it("自定义金额输入只认非负、最多两位小数", () => {
    expect(parseAmountInput("")).toEqual({ kind: "empty" });
    expect(parseAmountInput(" 88 ")).toEqual({ kind: "ok", cents: 8800 });
    expect(parseAmountInput("0.5")).toEqual({ kind: "ok", cents: 50 });
    expect(parseAmountInput("1.234")).toEqual({ kind: "format" });
    expect(parseAmountInput("-1")).toEqual({ kind: "format" });
    expect(parseAmountInput("1e3")).toEqual({ kind: "format" });
  });

  it("按语言显示金额；compact 时整元不带小数", () => {
    expect(formatMoney(5000, "CNY", "zh-CN")).toContain("50.00");
    expect(formatMoney(5000, "CNY", "zh-CN", true)).not.toContain(".00");
    expect(formatMoney(5050, "CNY", "zh-CN", true)).toContain("50.50");
    expect(formatMoney(100, "NOT-A-CODE", "zh-CN")).toBe("1.00 NOT-A-CODE");
  });
});

describe("parseWallet", () => {
  it("显示 available（含赠金），没有欠款时 debtCents 为 null", () => {
    expect(
      parseWallet({
        currency: "CNY",
        balance: "57.30000000",
        gift_balance: "5.00000000",
        available: "62.30000000",
        in_debt: false,
        debt: "0.00000000",
      }),
    ).toEqual({ balanceCents: 6230, giftCents: 500, debtCents: null, currency: "CNY" });
  });

  it("欠款时余额为负，欠款按正数记", () => {
    const wallet = parseWallet({
      currency: "CNY",
      balance: "-3.20000000",
      gift_balance: "0.00000000",
      available: "-3.20000000",
      in_debt: true,
      debt: "3.20000000",
    });
    expect(wallet).toEqual({
      balanceCents: -320,
      giftCents: null,
      debtCents: 320,
      currency: "CNY",
    });
  });

  it("没有钱包时各项为 0；缺余额返回 null", () => {
    expect(parseWallet({ available: "0", gift_balance: "0", in_debt: false })).toEqual({
      balanceCents: 0,
      giftCents: null,
      debtCents: null,
      currency: "CNY",
    });
    expect(parseWallet({ item: { currency: "CNY" } })).toBeNull();
    expect(parseWallet(null)).toBeNull();
  });
});

describe("parseRechargeConfig", () => {
  it("读档位、限额、渠道、实名要求、有效期、查单间隔、说明版本和客服（认不出的渠道丢掉）", () => {
    const config = parseRechargeConfig({
      currency: "CNY",
      channels: ["wechat", "alipay", "paypal", "wechat"],
      presets: ["10.00", "50.00", "100.00", "200.00", "50.00"],
      min_amount: "1.00",
      max_amount: "5000.00",
      max_pending_orders: 5,
      order_ttl_seconds: 1800,
      poll_interval_seconds: 2,
      real_name_required: true,
      real_name_verified: false,
      terms_version: 3,
      support_contact: "  客服邮箱 support@example.com ",
    });
    expect(config).toEqual({
      presetsCents: [1000, 5000, 10000, 20000],
      minCents: 100,
      maxCents: 500000,
      channels: ["wechat", "alipay"],
      realNameRequired: true,
      realNameVerified: false,
      orderTtlMs: 1_800_000,
      pollIntervalMs: 2_000,
      termsVersion: "3",
      supportContact: "客服邮箱 support@example.com",
    });
    expect(needsRealName(config)).toBe(true);
    expect(needsRealName({ ...config, realNameVerified: true })).toBe(false);
    expect(needsRealName({ ...config, realNameRequired: false })).toBe(false);
  });

  it("什么都没给时一律当没有，不在前端兜底写死", () => {
    expect(parseRechargeConfig(null)).toEqual({
      presetsCents: [],
      minCents: null,
      maxCents: null,
      channels: [],
      realNameRequired: false,
      realNameVerified: false,
      orderTtlMs: null,
      pollIntervalMs: null,
      termsVersion: null,
      supportContact: null,
    });
  });

  it("说明版本兼容字符串；空串、非法值当没给", () => {
    expect(parseRechargeConfig({ terms_version: " 2025-11 " }).termsVersion).toBe("2025-11");
    expect(parseRechargeConfig({ terms_version: "" }).termsVersion).toBeNull();
    expect(parseRechargeConfig({ terms_version: Number.NaN }).termsVersion).toBeNull();
    expect(parseRechargeConfig({ support_contact: "   " }).supportContact).toBeNull();
  });
});

describe("parseRechargeOrder", () => {
  const order = {
    order_no: "R7f3c0000000000000000000000000a91",
    status: "pending",
    amount: "50.00",
    currency: "CNY",
    channel: "wechat",
    qr_code_url: "weixin://wxpay/bizpayurl?pr=mock",
    expires_at: "2026-11-17T08:05:00Z",
  };

  it("读订单号、状态、金额、待支付链接和过期时间", () => {
    expect(parseRechargeOrder(order)).toEqual({
      orderNo: order.order_no,
      status: RECHARGE_ORDER_STATUS.PENDING,
      amountCents: 5000,
      currency: "CNY",
      channel: "wechat",
      payUrl: order.qr_code_url,
      expiresAtMs: Date.parse(order.expires_at),
      balanceAfterCents: null,
      debtOffsetCents: null,
    });
  });

  it("支付成功带新余额和抵扣的欠款；没有 expires_at 时为 null", () => {
    const paid = parseRechargeOrder({
      ...order,
      status: "paid",
      expires_at: undefined,
      balance_after: "46.80000000",
      debt_offset: "3.20000000",
    });
    expect(paid?.status).toBe(RECHARGE_ORDER_STATUS.PAID);
    expect(paid?.expiresAtMs).toBeNull();
    expect(paid?.balanceAfterCents).toBe(4680);
    expect(paid?.debtOffsetCents).toBe(320);
    expect(
      parseRechargeOrder({ ...order, status: "paid", debt_offset: "0.00000000" })?.debtOffsetCents,
    ).toBeNull();
  });

  it("expired 是正常状态，不是解析失败", () => {
    expect(parseRechargeOrder({ ...order, status: "expired" })?.status).toBe(
      RECHARGE_ORDER_STATUS.EXPIRED,
    );
  });

  it("状态认不出或缺关键字段返回 null", () => {
    expect(parseRechargeOrder({ ...order, status: "weird" })).toBeNull();
    expect(parseRechargeOrder({ ...order, order_no: "" })).toBeNull();
    expect(parseRechargeOrder({ ...order, amount: "0" })).toBeNull();
  });

  it("订单号只显示头尾", () => {
    expect(shortOrderNo(order.order_no)).toBe("R7f3c…0a91");
    expect(shortOrderNo("R123")).toBe("R123");
  });
});
