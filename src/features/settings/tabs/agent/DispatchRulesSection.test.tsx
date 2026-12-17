/**
 * 设置 › Agent › 安全「运行命令的默认规则」：企业账号列四条规则（上级、白名单允许，其他同事、外部来源
 * 不允许），白名单名单放在「白名单中的同事」那一条里；个人账号没有同事，只列外部来源一条、不读名单。
 * 名单本身的行为在 issues/allowlist/AllowlistPeople.test.tsx。
 */
import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../issues/allowlist/AllowlistPeople", () => ({
  AllowlistPeople: () => <div data-testid="people-stub" />,
}));

import { authManager } from "../../../../api/auth";
import { initI18n } from "../../../../i18n";
import { DispatchRulesSection } from "./DispatchRulesSection";
import { DISPATCH_RULE_ID, DISPATCH_RULE_TEST_ID } from "./dispatchRulesConstants";

/** 有没有企业登录态：只替换这一个读取，登录管理器其余部分用真的。 */
function signedIn(enterpriseToken: string | null) {
  vi.spyOn(authManager, "getEnterpriseToken").mockReturnValue(enterpriseToken);
}

const rules = () => screen.getAllByTestId(DISPATCH_RULE_TEST_ID);
const ruleOf = (id: string) => {
  const found = rules().find((rule) => rule.dataset.rule === id);
  if (!found) throw new Error(`没有规则 ${id}`);
  return found;
};

describe("DispatchRulesSection", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("企业账号：四条规则按顺序列出，各自的默认值写明", () => {
    signedIn("enterprise-token");
    render(<DispatchRulesSection />);
    expect(screen.getByRole("heading", { name: "运行命令的默认规则" })).toBeTruthy();
    expect(rules().map((rule) => [rule.dataset.rule, rule.dataset.allowed])).toEqual([
      [DISPATCH_RULE_ID.superior, "true"],
      [DISPATCH_RULE_ID.allowlist, "true"],
      [DISPATCH_RULE_ID.others, "false"],
      [DISPATCH_RULE_ID.external, "false"],
    ]);
    expect(within(ruleOf(DISPATCH_RULE_ID.superior)).getByText("垂直上级派来的任务")).toBeTruthy();
    expect(within(ruleOf(DISPATCH_RULE_ID.superior)).getByText("允许")).toBeTruthy();
    expect(within(ruleOf(DISPATCH_RULE_ID.others)).getByText("其他同事")).toBeTruthy();
    expect(within(ruleOf(DISPATCH_RULE_ID.others)).getByText("不允许")).toBeTruthy();
    expect(within(ruleOf(DISPATCH_RULE_ID.external)).getByText("不允许")).toBeTruthy();
  });

  it("企业账号：名单只放在「白名单中的同事」那一条里", () => {
    signedIn("enterprise-token");
    render(<DispatchRulesSection />);
    expect(screen.getAllByTestId("people-stub")).toHaveLength(1);
    expect(within(ruleOf(DISPATCH_RULE_ID.allowlist)).getByTestId("people-stub")).toBeTruthy();
    expect(within(ruleOf(DISPATCH_RULE_ID.allowlist)).getByText("白名单中的同事")).toBeTruthy();
  });

  it("个人账号：只列外部来源一条，不出现名单", () => {
    signedIn(null);
    render(<DispatchRulesSection />);
    expect(rules().map((rule) => rule.dataset.rule)).toEqual([DISPATCH_RULE_ID.external]);
    expect(screen.queryByTestId("people-stub")).toBeNull();
    expect(screen.getByText("GitHub、飞书等外部来源")).toBeTruthy();
  });
});
