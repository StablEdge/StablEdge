/** 个人余额不足（Q-301/302）：金额只在这个错误码下读；DAB 标了不可重试，但给手动「我已充值，重试」。 */
import { describe, expect, it } from "vitest";
import {
  DAB_ERROR_CODE,
  createDabErrorDetail,
  parseDabDetailEnvelope,
  parseDabSseError,
} from "./dabError";
import { decideDabError } from "./dabErrorPolicy";

const CODE = DAB_ERROR_CODE.PERSONAL_BALANCE_INSUFFICIENT;

describe("PERSONAL_BALANCE_INSUFFICIENT", () => {
  it("reads the flat amount from DAB's 402 envelope", () => {
    const detail = parseDabDetailEnvelope({
      detail: { code: CODE, message: "x", retryable: false, currency: "CNY", available: "-1.23" },
    });
    expect(detail?.personalBalance).toEqual({ currency: "CNY", availableCents: -123 });
  });

  it("prefers the sidecar's personal_balance projection over flat fields", () => {
    const detail = parseDabSseError({
      type: "error",
      code: CODE,
      message: "x",
      currency: "USD",
      available: "9.00",
      personal_balance: { currency: "CNY", available: "0", balance: "0.00" },
    });
    expect(detail?.personalBalance).toEqual({ currency: "CNY", availableCents: 0 });
  });

  it("falls back to balance and gives null without an amount", () => {
    const withBalance = parseDabSseError({
      type: "error",
      code: CODE,
      message: "x",
      personal_balance: { currency: "CNY", balance: "-0.50" },
    });
    expect(withBalance?.personalBalance).toEqual({ currency: "CNY", availableCents: -50 });
    const bare = parseDabSseError({ type: "error", code: CODE, message: "x" });
    expect(bare?.personalBalance).toBeNull();
  });

  it("reads the overdraft estimate only when both fields are present (Q-305)", () => {
    const blocked = parseDabSseError({
      type: "error",
      code: CODE,
      message: "x",
      personal_balance: {
        currency: "CNY",
        available: "0.50000000",
        estimated_cost: "2.61000000",
        overdraft_limit: "2.00000000",
      },
    });
    expect(blocked?.personalBalance).toEqual({
      currency: "CNY",
      availableCents: 50,
      overdraft: { estimatedCostCents: 261, limitCents: 200 },
    });
    const half = parseDabSseError({
      type: "error",
      code: CODE,
      message: "x",
      personal_balance: { currency: "CNY", available: "0.50", estimated_cost: "2.61" },
    });
    expect(half?.personalBalance).toEqual({ currency: "CNY", availableCents: 50 });
    expect(half?.personalBalance).not.toHaveProperty("overdraft");
  });

  it("ignores the same fields on other codes", () => {
    const detail = parseDabSseError({
      type: "error",
      code: DAB_ERROR_CODE.QUOTA_EXHAUSTED,
      message: "x",
      currency: "CNY",
      available: "1.00",
    });
    expect(detail?.personalBalance).toBeNull();
    expect(createDabErrorDetail(CODE, "x").personalBalance).toBeNull();
  });

  it("offers recharge and a manual retry although DAB marks it non-retryable", () => {
    const decision = decideDabError(createDabErrorDetail(CODE, "x", { retryable: false }));
    expect(decision.retryMode).toBe("none");
    expect(decision.actions).toEqual(["recharge", "retry", "dismiss"]);
    expect(decision.canRetry).toBe(true);
    expect(decision.pausesQueue).toBe(true);
    // 没声明 manualRetry 的 retryMode=none 错误照旧不给重试。
    const providerQuota = DAB_ERROR_CODE.PROVIDER_QUOTA_EXHAUSTED;
    expect(decideDabError(createDabErrorDetail(providerQuota, "x")).canRetry).toBe(false);
  });
});

// P-037：公司钱包用完。不能当成个人余额不足去引导个人充值，也不重试。
describe("COMPANY_BALANCE_INSUFFICIENT", () => {
  const COMPANY = DAB_ERROR_CODE.COMPANY_BALANCE_INSUFFICIENT;

  it("only lets the user dismiss, even if the server marks it retryable", () => {
    const decision = decideDabError(createDabErrorDetail(COMPANY, "x", { retryable: true }));
    expect(decision.known).toBe(true);
    expect(decision.textKey).toBe("errors.codes.companyBalanceInsufficient");
    expect(decision.retryMode).toBe("none");
    expect(decision.actions).toEqual(["dismiss"]);
    expect(decision.canRetry).toBe(false);
    expect(decision.pausesQueue).toBe(true);
  });

  it("never reads a personal balance from its denial body", () => {
    const detail = parseDabDetailEnvelope({
      detail: { code: COMPANY, message: "x", retryable: false, currency: "CNY", available: "0" },
    });
    expect(detail?.code).toBe(COMPANY);
    expect(detail?.personalBalance).toBeNull();
  });
});
