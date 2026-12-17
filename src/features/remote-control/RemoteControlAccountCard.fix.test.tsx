/**
 * 卡片底部的修复动作（UI 稿 11-06）：每种问题给一个按钮，按钮只做自己的事，不顺带打开详情。
 * 用真实 zh-CN 词条，和 `RemoteControlAccountCard.test.tsx` 一致。
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import type { ConnectorAccountConfig } from "../../generated/commands";
import type { AccountAction, AccountHealth } from "./accountHealth";
import { RemoteControlAccountCard } from "./RemoteControlAccountCard";

const TELEGRAM = {
  provider: "telegram",
  account_id: "tg-bot",
  enabled: true,
  model_key: "m",
  outbound_peer_allowlist: [],
} as unknown as ConnectorAccountConfig;

const health = (patch: Partial<AccountHealth>): AccountHealth => ({
  tag: "ok",
  problem: null,
  code: null,
  action: null,
  pending: 0,
  retry: false,
  ...patch,
});

function renderCard(account: ConnectorAccountConfig, value: AccountHealth) {
  const onAction = vi.fn();
  const onRetry = vi.fn();
  const onOpen = vi.fn();
  render(
    <RemoteControlAccountCard
      account={account}
      health={value}
      onOpen={onOpen}
      onAction={onAction}
      onRetry={onRetry}
    />,
  );
  const card = screen.getByRole("button", { name: /Telegram/ });
  return { card, onAction, onRetry, onOpen };
}

describe("RemoteControlAccountCard · 修复动作", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  const cases: Array<{
    name: string;
    value: Partial<AccountHealth>;
    button: string;
    action: AccountAction;
  }> = [
    {
      name: "缺凭据给「更新凭据」",
      value: { tag: "attention", problem: "secretMissing", action: "credential" },
      button: "更新凭据",
      action: "credential",
    },
    {
      name: "没选模型给「选择模型」",
      value: { tag: "setup", problem: "modelMissing", action: "model" },
      button: "选择模型",
      action: "model",
    },
    {
      name: "有人等放行给「去放行」，并写明几个",
      value: { tag: "ok", action: "approve", pending: 2 },
      button: "去放行",
      action: "approve",
    },
  ];

  for (const item of cases) {
    it(item.name, () => {
      const { card, onAction, onOpen } = renderCard(TELEGRAM, health(item.value));
      const fix = within(card).getByTestId("account-fix");
      fireEvent.click(within(fix).getByRole("button", { name: item.button }));
      expect(onAction).toHaveBeenCalledWith(item.action);
      // 卡片本身点开详情；修复按钮不能顺带把详情也打开。
      expect(onOpen).not.toHaveBeenCalled();
      if (item.action === "approve") expect(fix).toHaveTextContent("2 个新会话等你批准");
    });
  }

  it("连不上且可重试：按钮走重试，不发卡片动作", () => {
    const { card, onAction, onRetry } = renderCard(
      TELEGRAM,
      health({
        tag: "unreachable",
        problem: "unreachable",
        code: "CHANNEL_PROVIDER_NETWORK_UNREACHABLE",
        action: "retry",
        retry: true,
      }),
    );
    const fix = within(card).getByTestId("account-fix");
    fireEvent.click(within(fix).getByRole("button", { name: "立即重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onAction).not.toHaveBeenCalled();
    // 原码不上界面，只出人话。
    expect(card).not.toHaveTextContent("CHANNEL_PROVIDER_NETWORK_UNREACHABLE");
  });

  it("没有问题的卡片不出修复条", () => {
    const { card } = renderCard(TELEGRAM, health({}));
    expect(within(card).queryByTestId("account-fix")).toBeNull();
  });
});
