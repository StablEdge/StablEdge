/**
 * 渠道卡片对齐能力页（用户 11-07）：外框就是技能 / 插件卡的 `SkillCatalogCard` 那一份，
 * 状态标签、「⋯」与底部修复按钮都还在，按钮种类（主 / 次）不变。
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import type { ConnectorAccountConfig } from "../../generated/commands";
import {
  ACTION_BTN_CLASS,
  ACTION_BTN_PRIMARY_CLASS,
  CATALOG_ADD_CARD_CLASS,
  CATALOG_CARD_CLASS,
  CATALOG_CARD_INTERACTIVE_CLASS,
} from "../../components/Skills/catalogCardStyles";
import { SkillCatalogCard } from "../../components/Skills/SkillCatalogCard";
import type { AccountHealth } from "./accountHealth";
import { RemoteControlAccountCard } from "./RemoteControlAccountCard";
import { RemoteControlAccountGrid } from "./RemoteControlAccountGrid";

const WECHAT = {
  provider: "wechat",
  account_id: "wx-bot",
  enabled: true,
  model_key: "m",
  outbound_peer_allowlist: [],
} as unknown as ConnectorAccountConfig;

const EXPIRED: AccountHealth = {
  tag: "expired",
  problem: "expired",
  code: "CHANNEL_PROVIDER_WECHAT_TOKEN_STALE",
  action: "rescan",
  pending: 0,
  retry: false,
};

describe("渠道卡片复用能力卡外框", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("外框 class 与能力卡（SkillCatalogCard）逐字相同", () => {
    render(
      <>
        <RemoteControlAccountCard
          account={WECHAT}
          health={EXPIRED}
          onOpen={vi.fn()}
          onAction={vi.fn()}
        />
        <SkillCatalogCard title="skill" onClick={vi.fn()} />
      </>,
    );
    const card = screen.getByRole("button", { name: /微信/ });
    const skill = screen.getByRole("button", { name: "skill" });
    expect(card.className).toBe(skill.className);
    expect(card.className).toBe(`${CATALOG_CARD_CLASS} ${CATALOG_CARD_INTERACTIVE_CLASS}`);
    expect(within(card).getByRole("heading", { name: "微信" })).toBeInTheDocument();
    expect(card).toHaveTextContent("wx-bot");
  });

  it("状态标签、「⋯」、底部修复按钮都在；失效时按钮仍是主按钮", () => {
    const onAction = vi.fn();
    const onOpen = vi.fn();
    render(
      <RemoteControlAccountCard
        account={WECHAT}
        health={EXPIRED}
        onOpen={onOpen}
        onAction={onAction}
      />,
    );
    const card = screen.getByRole("button", { name: /微信/ });
    expect(card.querySelector("[data-status-tone]")).toHaveTextContent("登录失效");
    expect(within(card).getByRole("button", { name: "更多操作" })).toBeInTheDocument();
    const rescan = within(within(card).getByTestId("account-fix")).getByRole("button", {
      name: "重新扫码",
    });
    expect(rescan.className).toBe(ACTION_BTN_PRIMARY_CLASS);
    fireEvent.click(rescan);
    expect(onAction).toHaveBeenCalledWith("rescan");
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("有新会话等放行：次按钮用能力卡的 ACTION_BTN_CLASS", () => {
    render(
      <RemoteControlAccountCard
        account={WECHAT}
        health={{ ...EXPIRED, tag: "ok", problem: null, code: null, action: "approve", pending: 1 }}
        onOpen={vi.fn()}
        onAction={vi.fn()}
      />,
    );
    const fix = screen.getByTestId("account-fix");
    expect(within(fix).getByRole("button", { name: "去放行" }).className).toBe(ACTION_BTN_CLASS);
  });

  it("未配完（选模型）：修复按钮是次按钮，文字不红；图标角上是空心连接点", () => {
    render(
      <RemoteControlAccountCard
        account={{ ...WECHAT, model_key: undefined } as never}
        health={{ ...EXPIRED, tag: "setup", problem: "modelMissing", code: null, action: "model" }}
        onOpen={vi.fn()}
        onAction={vi.fn()}
      />,
    );
    const card = screen.getByRole("button", { name: /微信/ });
    const fix = within(card).getByTestId("account-fix");
    expect(within(fix).getByRole("button", { name: "选择模型" }).className).toBe(ACTION_BTN_CLASS);
    expect(fix.innerHTML).not.toContain("text-danger");
    expect(card.querySelector("[data-connection-dot]")).toHaveAttribute(
      "data-connection-dot",
      "hollow",
    );
    expect(card.querySelector("[data-status-tone]")).toHaveAttribute("data-status-tone", "ok");
  });

  it("断开：状态标签、修复行、连接点是红；状态标签里不再另画圆点", () => {
    render(
      <RemoteControlAccountCard
        account={WECHAT}
        health={EXPIRED}
        onOpen={vi.fn()}
        onAction={vi.fn()}
      />,
    );
    const card = screen.getByRole("button", { name: /微信/ });
    expect(card.querySelector("[data-connection-dot]")).toHaveAttribute(
      "data-connection-dot",
      "broken",
    );
    const tag = card.querySelector("[data-status-tone]") as HTMLElement;
    expect(tag).toHaveAttribute("data-status-tone", "bad");
    expect(tag.className).toContain("[&>span:first-child]:hidden");
    expect(within(card).getByTestId("account-fix").innerHTML).toContain("text-danger");
  });

  it("meta 是「·」分隔的纯文字：完全操作用主文字色加盾牌，不再是红；其余项不带图标", () => {
    render(
      <RemoteControlAccountCard
        account={{ ...WECHAT, permission: "full", allow_send_files: true } as never}
        health={{ ...EXPIRED, tag: "ok", problem: null, code: null, action: null }}
        onOpen={vi.fn()}
        onAction={vi.fn()}
      />,
    );
    const meta = screen.getByTestId("rc-card-meta");
    expect(meta.className).toContain("tabular-nums");
    expect(meta.className).toContain("text-fg-muted");
    expect(meta.innerHTML).not.toContain("text-danger");
    expect(meta.querySelectorAll("svg")).toHaveLength(1);
    const full = meta.querySelector("[data-permission='full']") as HTMLElement;
    expect(full.className).toContain("text-fg");
    expect(full.querySelector("svg")).not.toBeNull();
    // 权限 · 模型 · 会话数 · 可发文件：四段之间三个分隔点。
    expect(meta.textContent?.match(/·/g)).toHaveLength(3);
    const card = screen.getByRole("button", { name: /微信/ });
    expect(card.querySelector("[data-connection-dot]")).toHaveAttribute(
      "data-connection-dot",
      "solid",
    );
  });

  it("网格里不再放「添加渠道」虚线卡（Q391）：入口只留页头主按钮", () => {
    render(
      <RemoteControlAccountGrid
        context={{
          config: { enabled: true, accounts: [WECHAT] } as never,
          secretPresence: {},
          accountCodes: new Map(),
          connector: null,
        }}
        filter="all"
        leading={<div data-testid="mobile-card" />}
        onOpen={vi.fn()}
        onIntent={vi.fn()}
      />,
    );
    const grid = screen.getByTestId("rc-grid");
    expect(screen.queryByRole("button", { name: /添加渠道/ })).toBeNull();
    for (const child of Array.from(grid.children)) {
      expect(child.className).not.toBe(CATALOG_ADD_CARD_CLASS);
    }
    expect(grid.innerHTML).not.toContain("border-dashed");
    // 手机卡 + 一张渠道卡，没有别的格子。
    expect(grid.children).toHaveLength(2);
  });
});
