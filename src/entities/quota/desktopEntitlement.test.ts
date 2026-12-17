import { describe, expect, it } from "vitest";

import {
  parseEntitlementResponse,
  parseOwnershipDepartment,
  parseQuotaSnapshot,
  canOfferBudgetExtension,
  inferenceBlockReason,
  isQuotaExhausted,
} from "./desktopEntitlement";
import {
  formatQuotaDisplay,
  quotaAmountPercent,
  quotaBarSharePercent,
  sumQuotaAmounts,
  maxQuotaAmount,
  isQuotaAmountGreater,
} from "./quotaDisplay";
import { DAB_ERROR_CATALOG, DAB_ERROR_CODE, DabHttpError, parseDabDetailEnvelope } from "../errors";

const QUOTA = {
  yyyymm: 202608,
  budget: "200.00000000",
  used: "85.50000000",
  remaining: "114.50000000",
  unlimited: false,
  source: "department",
};

const QUOTA_SNAPSHOT = {
  ...QUOTA,
  byModel: [],
};

describe("parseQuotaSnapshot", () => {
  it("keeps eight-decimal strings and rejects numeric money fields", () => {
    expect(parseQuotaSnapshot(QUOTA)).toEqual(QUOTA_SNAPSHOT);
    expect(parseQuotaSnapshot({ ...QUOTA, remaining: 114.5 })).toBeNull();
  });

  it("parses by_model amounts and skips invalid items", () => {
    const quota = parseQuotaSnapshot({
      ...QUOTA,
      by_model: [
        {
          model_key: "kimi-k3",
          model_name: "Kimi K3",
          amount: "80.12000000",
          total_tokens: 1180000,
        },
        { model_key: "bad", amount: 1.2, total_tokens: 10 },
        {
          model_key: "claude",
          amount: "5.38000000",
          total_tokens: "42000",
        },
      ],
    });
    expect(quota?.byModel).toEqual([
      {
        modelKey: "kimi-k3",
        modelName: "Kimi K3",
        amount: "80.12000000",
        totalTokens: 1180000,
      },
      {
        modelKey: "claude",
        modelName: "claude",
        amount: "5.38000000",
        totalTokens: 42000,
      },
    ]);
  });

  it("does not treat unlimited remaining=0 as exhausted", () => {
    const quota = parseQuotaSnapshot({
      ...QUOTA,
      remaining: "0.00000000",
      unlimited: true,
    });
    expect(quota?.unlimited).toBe(true);
    expect(isQuotaExhausted(quota, true)).toBe(false);
    expect(formatQuotaDisplay(quota!, { unlimited: "不限额", unit: "元/月" })).toBe("不限额");
  });

  it("formats finite quota to two decimals without floating-point rounding", () => {
    const quota = parseQuotaSnapshot({
      ...QUOTA,
      remaining: "114.50999999",
    });
    expect(formatQuotaDisplay(quota!, { unlimited: "不限额", unit: "元/月" })).toBe(
      "114.50 / 200.00 元/月",
    );
  });

  it("keeps a minus when used exceeds budget", () => {
    const quota = parseQuotaSnapshot({
      ...QUOTA,
      used: "200.08007740",
      remaining: "-0.08007740",
    });
    expect(quota?.remaining).toBe("-0.08007740");
    expect(formatQuotaDisplay(quota!, { unlimited: "不限额", unit: "元/月" })).toBe(
      "-0.08 / 200.00 元/月",
    );
  });
});

describe("parseOwnershipDepartment / parseEntitlementResponse", () => {
  it("maps DAB entitlement snapshot", () => {
    const parsed = parseEntitlementResponse({
      can_use_agent: true,
      can_start_inference: true,
      denial_codes: [],
      subject: {
        user_uuid: "u1",
        company_uuid: "c1",
        company_user_uuid: "m1",
        ownership_department: {
          department_uuid: "d1",
          department_code: "A1",
          department_name: "研发部",
          level: 2,
        },
      },
      quota: QUOTA,
      evaluated_at: "2026-08-20T06:00:00Z",
    });
    expect(parsed.canUseAgent).toBe(true);
    expect(parsed.canStartInference).toBe(true);
    expect(parsed.ownershipDepartment?.departmentName).toBe("研发部");
    expect(parsed.quota?.remaining).toBe("114.50000000");
    expect(parsed.extensionOptions).toEqual([]);
  });

  it("maps the personal entitlement (owner_type user) with wallet and real-name flag", () => {
    // DAB 448423f staging 样例（对齐稿 §7b）。
    const parsed = parseEntitlementResponse({
      owner_type: "user",
      can_use_agent: true,
      can_start_inference: false,
      denial_codes: ["REAL_NAME_REQUIRED"],
      subject: { user_uuid: "u1", company_uuid: null },
      quota: null,
      wallet: {
        currency: "CNY",
        available: "0.00945500",
        balance: "-0.00032400",
        gift_balance: "0.00977900",
      },
      real_name_verified: false,
      extension_options: [],
    });
    expect(parsed.companyUuid).toBe("");
    expect(parsed.quota).toBeNull();
    expect(parsed.denialCodes).toEqual(["REAL_NAME_REQUIRED"]);
    expect(parsed.personal).toEqual({
      wallet: { currency: "CNY", availableCents: 1, balanceCents: 0, giftCents: 1 },
      realNameVerified: false,
    });

    const zeroed = parseEntitlementResponse({
      owner_type: "user",
      wallet: { currency: "CNY", available: "0E-8", balance: "0E-8", gift_balance: "0E-8" },
    });
    expect(zeroed.personal?.wallet?.availableCents).toBe(0);
    expect(zeroed.personal?.realNameVerified).toBeNull();
    expect(parseEntitlementResponse({ can_use_agent: true }).personal).toBeNull();
  });

  it("parses self-serve extension_options and hides the entry for unlimited or role_exempt", () => {
    const parsed = parseEntitlementResponse({
      can_use_agent: true,
      can_start_inference: false,
      denial_codes: ["QUOTA_EXHAUSTED"],
      subject: { user_uuid: "u1", company_uuid: "c1", company_user_uuid: "m1" },
      quota: { ...QUOTA, remaining: "-0.08007740", used: "200.08007740" },
      extension_options: [
        { amount: 100, label: "+100 元" },
        { amount: 0, label: "bad" },
        { amount: 300, label: "+300 元" },
      ],
    });
    expect(parsed.extensionOptions).toEqual([
      { amount: 100, label: "+100 元" },
      { amount: 300, label: "+300 元" },
    ]);
    // 管理员没填 label 时留空，由界面按语言显示金额（Q479），不在这里拼「+N」。
    const unlabeled = parseEntitlementResponse({ extension_options: [{ amount: 50 }] });
    expect(unlabeled.extensionOptions).toEqual([{ amount: 50, label: "" }]);
    expect(canOfferBudgetExtension(parsed.quota, parsed.extensionOptions)).toBe(true);
    expect(
      canOfferBudgetExtension({ ...QUOTA_SNAPSHOT, unlimited: true }, parsed.extensionOptions),
    ).toBe(false);
    expect(
      canOfferBudgetExtension(
        { ...QUOTA_SNAPSHOT, source: "role_exempt" },
        parsed.extensionOptions,
      ),
    ).toBe(false);
    expect(canOfferBudgetExtension(parsed.quota, [])).toBe(false);
  });

  it("treats missing department as null", () => {
    expect(parseOwnershipDepartment(null)).toBeNull();
  });
});

describe("inferenceBlockReason", () => {
  it("only blocks on authoritative server denials", () => {
    expect(
      inferenceBlockReason({ canUseAgent: true, canStartInference: true, lastErrorCode: null }),
    ).toBeNull();
    // 准入服务瞬时不可用但上一份快照仍允许：不阻塞（DAB 每次请求会自行 fail-closed）。
    expect(
      inferenceBlockReason({
        canUseAgent: true,
        canStartInference: true,
        lastErrorCode: DAB_ERROR_CODE.ENTITLEMENT_UNAVAILABLE,
      }),
    ).toBeNull();
    expect(
      inferenceBlockReason({
        canUseAgent: true,
        canStartInference: false,
        lastErrorCode: DAB_ERROR_CODE.QUOTA_EXHAUSTED,
      }),
    ).toBe("quota_exhausted");
    expect(
      inferenceBlockReason({
        canUseAgent: false,
        canStartInference: false,
        lastErrorCode: DAB_ERROR_CODE.DESKTOP_PRODUCT_DISABLED,
      }),
    ).toBe("product_disabled");
    expect(
      inferenceBlockReason({
        canUseAgent: false,
        canStartInference: false,
        lastErrorCode: DAB_ERROR_CODE.AGENT_ACCESS_DENIED,
      }),
    ).toBe("agent_access_denied");
  });

  it("company wallet exhausted is its own reason, not quota exhausted (P-037)", () => {
    expect(
      inferenceBlockReason({
        canUseAgent: true,
        canStartInference: false,
        lastErrorCode: DAB_ERROR_CODE.COMPANY_BALANCE_INSUFFICIENT,
      }),
    ).toBe("company_balance_insufficient");
  });
});

describe("parseDabDetailEnvelope", () => {
  it("parses QUOTA_EXHAUSTED with quota payload", () => {
    const parsed = parseDabDetailEnvelope({
      detail: {
        code: DAB_ERROR_CODE.QUOTA_EXHAUSTED,
        message: "QUOTA_EXHAUSTED",
        quota: { ...QUOTA, remaining: "-0.08007740", used: "200.08007740" },
      },
    });
    expect(parsed?.code).toBe(DAB_ERROR_CODE.QUOTA_EXHAUSTED);
    expect(parsed?.quota?.remaining).toBe("-0.08007740");
    expect(DAB_ERROR_CATALOG[DAB_ERROR_CODE.QUOTA_EXHAUSTED].textKey).toBe(
      "errors.codes.quotaExhausted",
    );
    const err = new DabHttpError(403, parsed!);
    expect(err.code).toBe(DAB_ERROR_CODE.QUOTA_EXHAUSTED);
  });
});

describe("quotaAmountPercent", () => {
  it("uses monthly budget as 100% and model amount as the numerator", () => {
    expect(quotaAmountPercent("85.50000000", "200.00000000")).toBe(42);
    expect(quotaAmountPercent("80.12000000", "200.00000000")).toBe(40);
    expect(quotaAmountPercent("5.38000000", "200.00000000")).toBe(2);
  });

  it("sums amounts and picks the larger scale for overspend bars", () => {
    expect(sumQuotaAmounts(["20.00000000", "10.00000000"])).toBe("30.00000000");
    expect(maxQuotaAmount("30.00000000", "25.00000000")).toBe("30.00000000");
    expect(isQuotaAmountGreater("30.00000000", "25.00000000")).toBe(true);
    expect(quotaAmountPercent("20.00000000", "30.00000000")).toBe(66);
    expect(quotaAmountPercent("25.00000000", "30.00000000")).toBe(83);
  });

  it("keeps a 1% bar slice when amount is positive but rounds to 0%", () => {
    expect(quotaAmountPercent("0.00400000", "25.00000000")).toBe(0);
    expect(quotaBarSharePercent("0.00400000", "25.00000000")).toBe(1);
    expect(quotaBarSharePercent("0.00000000", "25.00000000")).toBe(0);
  });
});
