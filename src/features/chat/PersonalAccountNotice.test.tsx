/**
 * 个人账号（Q-305）输入框上方的固定提示：未开放只有一句话、不给重试；未实名带「去网页完成实名」
 * 和「我已实名，重试」（先刷新一次权益，用后台方式，避免提示闪成额度用尽）；余额不足走余额提示。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useEnterpriseEntitlementStore } from "../../stores/enterpriseEntitlementStore";
import { PERSONAL_NOTICE_TEST_ID } from "./PersonalAccountNotice";
import { ThreadComposerNotice } from "./ThreadComposerNotice";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../quota-extension", () => ({
  BudgetExtensionEntry: () => null,
  QuotaRefreshButton: () => null,
}));
vi.mock("../auth/RealNameWebAction", () => ({
  RealNameWebButton: () => <button type="button">realName.web</button>,
}));
vi.mock("../billing/personal-recharge/BalanceInsufficientNotice", () => ({
  BalanceInsufficientNotice: ({ onRetry }: { onRetry?: () => void }) => (
    <button type="button" onClick={onRetry}>
      balance.retry
    </button>
  ),
}));

const initialRefresh = useEnterpriseEntitlementStore.getState().refresh;

afterEach(() => {
  useEnterpriseEntitlementStore.setState({ refresh: initialRefresh });
});

function stubRefresh() {
  const refresh = vi.fn(async () => {});
  useEnterpriseEntitlementStore.setState({ refresh });
  return refresh;
}

describe("ThreadComposerNotice · 个人账号", () => {
  it("个人对话未开放：固定一句说明，不给重试，也不显示对话错误条", () => {
    render(<ThreadComposerNotice threadId="t1" blockReason="personal_chat_not_enabled" />);
    const notice = screen.getByTestId(PERSONAL_NOTICE_TEST_ID);
    expect(notice).toHaveTextContent("composer.personalChatNotEnabled");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("未实名：去网页完成实名 +「我已实名，重试」只后台刷新一次权益", () => {
    const refresh = stubRefresh();
    render(<ThreadComposerNotice threadId="t1" blockReason="real_name_required" />);
    expect(screen.getByTestId(PERSONAL_NOTICE_TEST_ID)).toHaveTextContent(
      "errors.codes.realNameRequired",
    );
    expect(screen.getByText("realName.web")).toBeInTheDocument();

    const retry = screen.getByText("errors.actions.retryAfterRealName");
    fireEvent.click(retry);
    fireEvent.click(retry);
    expect(refresh).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledWith({ background: true });
  });

  it("余额不足：走余额提示，「我已充值，重试」刷新权益", () => {
    const refresh = stubRefresh();
    render(<ThreadComposerNotice threadId={null} blockReason="personal_balance_insufficient" />);
    fireEvent.click(screen.getByText("balance.retry"));
    expect(refresh).toHaveBeenCalledWith({ background: true });
  });

  it("没有可用模型、账号不可用：各一句说明", () => {
    const { rerender } = render(
      <ThreadComposerNotice threadId="t1" blockReason="no_available_models" />,
    );
    expect(screen.getByTestId(PERSONAL_NOTICE_TEST_ID)).toHaveTextContent(
      "errors.codes.noAvailableModels",
    );
    rerender(<ThreadComposerNotice threadId="t1" blockReason="user_not_usable" />);
    expect(screen.getByTestId(PERSONAL_NOTICE_TEST_ID)).toHaveTextContent(
      "errors.codes.userNotUsable",
    );
  });
});
