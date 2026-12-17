import { describe, expect, it } from "vitest";

import { buildAccountSummary } from "./accountSummary";

describe("buildAccountSummary", () => {
  it("没有公司名时视为个人，不展示企业归属", () => {
    const summary = buildAccountSummary({
      profile: { realName: "张三", nickname: "三哥", avatarUrl: "" },
      username: "zhangsan",
    });
    expect(summary.quota).toEqual({ status: "unavailable" });
    expect(summary.affiliation).toEqual({ kind: "personal" });
  });

  it("有公司名时展示企业归属", () => {
    const summary = buildAccountSummary({
      profile: { realName: "张三", nickname: "三哥", avatarUrl: "" },
      username: "zhangsan",
      companyName: "Acme",
    });
    expect(summary.affiliation).toEqual({ kind: "enterprise", companyName: "Acme" });
  });

  it("maps entitlement quota strings and department", () => {
    const summary = buildAccountSummary({
      profile: { realName: "张三", nickname: "三哥", avatarUrl: "" },
      username: "zhangsan",
      companyName: "Acme",
      departmentName: "研发部",
      quota: {
        yyyymm: 202608,
        budget: "200.00000000",
        used: "85.50000000",
        remaining: "114.50000000",
        unlimited: false,
        source: "department",
        byModel: [
          {
            modelKey: "kimi-k3",
            modelName: "Kimi K3",
            amount: "80.12000000",
            totalTokens: 1180000,
          },
        ],
      },
    });
    expect(summary.quota).toEqual({
      status: "available",
      remaining: "114.50000000",
      total: "200.00000000",
      used: "85.50000000",
      unlimited: false,
      byModel: [
        {
          modelKey: "kimi-k3",
          modelName: "Kimi K3",
          amount: "80.12000000",
          totalTokens: 1180000,
        },
      ],
    });
    expect(summary.affiliation).toEqual({
      kind: "enterprise",
      companyName: "Acme",
      departmentName: "研发部",
    });
  });
});
