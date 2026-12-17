import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { AccountSummarySection } from "./AccountSummarySection";

const labels = {
  quotaTitle: "可用额度",
  quotaLoading: "加载中…",
  quotaUnavailable: "暂不可用",
  quotaUnlimited: "不限额",
  quotaUnit: "元/月",
  quotaMonthly: "当月用量",
  quotaPercent: "{{percent}}%",
  quotaTokens: "{{count}} token",
  quotaNoModels: "暂无分模型用量",
  affiliationTitle: "用户归属",
  department: "部门",
};

describe("AccountSummarySection", () => {
  it("展示不可用额度，个人不展示归属栏", () => {
    render(
      <AccountSummarySection
        quota={{ status: "unavailable" }}
        affiliation={{ kind: "personal" }}
        labels={labels}
      />,
    );
    expect(screen.getByText("可用额度")).toBeTruthy();
    expect(screen.getByText("暂不可用")).toBeTruthy();
    expect(screen.queryByText("用户归属")).toBeNull();
    expect(screen.queryByText("个人")).toBeNull();
    expect(screen.queryByText("未知")).toBeNull();
  });

  it("企业态主行显示公司全名，部门作次行", () => {
    render(
      <AccountSummarySection
        quota={{ status: "available", remaining: 12, total: 100, unit: "次" }}
        affiliation={{
          kind: "enterprise",
          companyName: "外脑知能测试环境",
          departmentName: "R&D",
        }}
        labels={labels}
      />,
    );
    expect(screen.getByText("12 / 100 次")).toBeTruthy();
    expect(screen.getByText("用户归属")).toBeTruthy();
    expect(screen.getByText("外脑知能测试环境")).toBeTruthy();
    expect(screen.queryByText("企业")).toBeNull();
    expect(screen.queryByText("公司: 外脑知能测试环境")).toBeNull();
    expect(screen.getByText("部门: R&D")).toBeTruthy();
  });

  it("个人态不展示归属栏", () => {
    render(
      <AccountSummarySection
        quota={{ status: "loading" }}
        affiliation={{ kind: "personal" }}
        labels={labels}
      />,
    );
    expect(screen.getByText("加载中…")).toBeTruthy();
    expect(screen.queryByText("用户归属")).toBeNull();
    expect(screen.queryByText("个人")).toBeNull();
    expect(screen.queryByText(/公司:/)).toBeNull();
  });

  it("额度字符串截取到两位小数，不限额仍统计当月用量", () => {
    const { rerender } = render(
      <AccountSummarySection
        quota={{
          status: "available",
          remaining: "114.50999999",
          total: "200.00000000",
        }}
        affiliation={{ kind: "personal" }}
        labels={labels}
      />,
    );
    expect(screen.getByText("114.50 / 200.00 元/月")).toBeTruthy();
    rerender(
      <AccountSummarySection
        quota={{
          status: "available",
          remaining: "0.00000000",
          total: "0.00000000",
          used: "85.50999999",
          unlimited: true,
          byModel: [
            {
              modelKey: "claude",
              modelName: "Claude",
              amount: "85.50999999",
              totalTokens: 42000,
            },
          ],
        }}
        affiliation={{ kind: "personal" }}
        labels={labels}
      />,
    );
    expect(screen.getByText("不限额 · 当月用量 85.50 元/月")).toBeTruthy();
    expect(screen.getByTestId("quota-unlimited-usage")).toBeTruthy();
    expect(screen.getByText("Claude")).toBeTruthy();
    expect(screen.getByText("85.50")).toBeTruthy();
    expect(screen.getByText("42000 token")).toBeTruthy();
    expect(screen.queryByRole("meter")).toBeNull();
  });

  it("displays negative remaining truncated to two decimals", () => {
    render(
      <AccountSummarySection
        quota={{
          status: "available",
          remaining: "-0.08007740",
          total: "25.00000000",
          used: "25.08007740",
        }}
        affiliation={{ kind: "personal" }}
        labels={labels}
      />,
    );
    expect(screen.getByText("-0.08 / 25.00 元/月")).toBeTruthy();
    expect(screen.getByText("100%")).toBeTruthy();
    expect(screen.getByText("100%").className).toContain("text-fg-muted");
    expect(screen.getByRole("meter")).toHaveAttribute("aria-valuenow", "100");
    expect(screen.getByRole("meter").querySelector(".bg-danger")).toBeNull();
    expect(screen.getByTestId("quota-budget-mark")).toBeTruthy();
    fireEvent.pointerEnter(screen.getByTestId("quota-usage-bar"));
    expect(screen.getByText("暂无分模型用量")).toBeTruthy();
  });

  it("keeps budget as the 100% track and extends model segments into overspend", () => {
    render(
      <AccountSummarySection
        quota={{
          status: "available",
          remaining: "-5.00000000",
          total: "25.00000000",
          used: "30.00000000",
          byModel: [
            {
              modelKey: "kimi-k3",
              modelName: "Kimi K3",
              amount: "20.00000000",
              totalTokens: 1000,
            },
            {
              modelKey: "claude",
              modelName: "Claude",
              amount: "10.00000000",
              totalTokens: 400,
            },
          ],
        }}
        affiliation={{ kind: "personal" }}
        labels={labels}
      />,
    );
    expect(screen.getByText("120%")).toBeTruthy();
    const segments = screen.getAllByTestId("quota-usage-segment");
    expect(segments[0]).toHaveStyle({ width: "66%" });
    expect(segments[1]).toHaveStyle({ width: "33%" });
    expect(screen.getByTestId("quota-budget-mark")).toHaveStyle({ left: "83%" });
  });

  it("uses each model's amount against monthly budget as 100%", () => {
    render(
      <AccountSummarySection
        quota={{
          status: "available",
          remaining: "114.50000000",
          total: "200.00000000",
          used: "85.50000000",
          byModel: [
            {
              modelKey: "kimi-k3",
              modelName: "Kimi K3",
              amount: "80.12000000",
              totalTokens: 1180000,
            },
            {
              modelKey: "claude",
              modelName: "Claude",
              amount: "5.38000000",
              totalTokens: 42000,
            },
          ],
        }}
        affiliation={{ kind: "personal" }}
        labels={labels}
      />,
    );
    expect(screen.getByText("114.50 / 200.00 元/月")).toBeTruthy();
    expect(screen.getByText("42%")).toBeTruthy();
    expect(screen.getByLabelText("当月用量")).toBeTruthy();
    expect(screen.queryByText("Kimi K3")).toBeNull();
    const segments = screen.getAllByTestId("quota-usage-segment");
    expect(segments).toHaveLength(2);
    expect(segments[0].className).toContain("bg-brand-500");
    expect(segments[1].className).toContain("bg-info");
    fireEvent.pointerEnter(screen.getByTestId("quota-usage-bar"));
    expect(screen.getByRole("tooltip")).toBeTruthy();
    expect(screen.getByRole("tooltip").className.split(/\s+/)).toContain("z-[60]");
    expect(screen.getByText("Kimi K3")).toBeTruthy();
    expect(screen.getByText("40% · 80.12")).toBeTruthy();
    expect(screen.getByText("1180000 token")).toBeTruthy();
    expect(screen.getByText("Claude")).toBeTruthy();
    expect(screen.getByText("2% · 5.38")).toBeTruthy();
    expect(screen.getByText("42000 token")).toBeTruthy();
    expect(screen.getByText("42%")).toBeTruthy();
    expect(screen.getByRole("meter")).toHaveAttribute("aria-valuenow", "42");
    expect(screen.getByRole("meter").className).toContain("rounded-full");
    expect(screen.getByRole("meter").className).toContain("bg-surface-muted");
  });

  it("keeps a near-zero model slice on the usage bar", () => {
    render(
      <AccountSummarySection
        quota={{
          status: "available",
          remaining: "0.00000000",
          total: "25.00000000",
          used: "25.06400000",
          byModel: [
            {
              modelKey: "kimi-k3",
              modelName: "kimi-k3",
              amount: "13.75000000",
              totalTokens: 2452012,
            },
            {
              modelKey: "qwen3.7-plus",
              modelName: "qwen3.7-plus",
              amount: "10.73000000",
              totalTokens: 5658446,
            },
            {
              modelKey: "qwen3.6-plus",
              modelName: "qwen3.6-plus",
              amount: "0.58000000",
              totalTokens: 19542,
            },
            {
              modelKey: "deepseek-v4-flash",
              modelName: "deepseek-v4-flash",
              amount: "0.00400000",
              totalTokens: 75,
            },
          ],
        }}
        affiliation={{ kind: "personal" }}
        labels={labels}
      />,
    );
    const segments = screen.getAllByTestId("quota-usage-segment");
    expect(segments).toHaveLength(4);
    expect(segments[3].className).toContain("bg-brand-200");
    expect(segments[3]).toHaveStyle({ width: "1%" });
    fireEvent.pointerEnter(screen.getByTestId("quota-usage-bar"));
    expect(screen.getByText("0% · 0.00")).toBeTruthy();
    expect(screen.getByText("75 token")).toBeTruthy();
  });

  it("puts refresh and apply actions on the quota title row", () => {
    render(
      <AccountSummarySection
        quota={{ status: "available", remaining: "-0.08007740", total: "25.00000000" }}
        affiliation={{ kind: "personal" }}
        labels={labels}
        quotaRefresh={<button type="button" aria-label="刷新额度" />}
        quotaApply={<button type="button">申请</button>}
      />,
    );
    expect(screen.getByRole("button", { name: "刷新额度" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "申请" })).toBeTruthy();
  });
});
