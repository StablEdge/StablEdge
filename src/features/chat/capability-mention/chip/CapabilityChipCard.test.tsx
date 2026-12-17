// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CapabilityRef } from "../../../../entities/chat";
import type { CliToolEntry } from "../../../../generated/commands";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { mode?: string }) => (opts?.mode ? `${key}:${opts.mode}` : key),
    i18n: { language: "zh-CN" },
  }),
}));

import { CapabilityChipCard } from "./CapabilityChipCard";
import type { CapabilityLookup } from "../catalog/capabilitySnapshotStore";
import type { CapabilityItem } from "../catalog/capabilitySources";
import type { CapabilityStatus } from "./capabilityStatus";
import { CAPABILITY_REASON } from "../ref/constants";

const CLI: CapabilityRef = { kind: "cli", title: "gh", target: "gh" };

const PLUGIN: CapabilityRef = { kind: "plugin", title: "PPT 助手", target: "demo.ppt" };
const PLUGIN_ITEM: CapabilityItem = {
  ref: PLUGIN,
  description: "做幻灯片",
  reason: null,
  notice: null,
  pluginAccess: "conversation",
};

const LOOKUP: CapabilityLookup = {
  ready: true,
  items: new Map(),
  toolsByServer: {},
  sources: {
    plugins: [
      {
        plugin_id: "demo.ppt",
        version: "1.2.0",
      } as unknown as CapabilityLookup["sources"]["plugins"][number],
    ],
    servers: [],
    cli: [
      {
        name: "gh",
        version: "2.50.0",
        path: "C:/bin/gh.exe",
        secretEnvNames: ["GH_TOKEN"],
      } as unknown as CliToolEntry,
    ],
  },
};

function status(overrides: Partial<CapabilityStatus>): CapabilityStatus {
  return {
    level: "ok",
    reason: null,
    notice: null,
    icon: null,
    item: null,
    server: null,
    ...overrides,
  };
}

function renderCard(
  s: CapabilityStatus,
  onSwitchToAgent?: () => void,
  extra: { reference?: CapabilityRef; modeLabel?: string } = {},
) {
  const actions = { close: vi.fn(), open: vi.fn() };
  render(
    <CapabilityChipCard
      reference={extra.reference ?? CLI}
      status={s}
      lookup={LOOKUP}
      actions={actions}
      onSwitchToAgent={onSwitchToAgent}
      modeLabel={extra.modeLabel}
    />,
  );
  return actions;
}

const renderPlugin = (s: Partial<CapabilityStatus>) =>
  renderCard(status({ item: PLUGIN_ITEM, ...s }), undefined, { reference: PLUGIN });

describe("CapabilityChipCard", () => {
  it("CLI 卡：类型标签、等宽名字、版本 / 来源 / 密钥变量，底部「在能力页查看」", () => {
    const actions = renderCard(status({}));
    const card = screen.getByTestId("capability-chip-card");
    expect(card).toHaveTextContent("chip.card.kind.cli");
    expect(screen.getByTitle("gh").className).toContain("font-mono");
    expect(card).toHaveTextContent("2.50.0");
    expect(card).toHaveTextContent("C:/bin/gh.exe");
    expect(card).toHaveTextContent("GH_TOKEN");
    expect(card).toHaveTextContent("chip.card.status.ok.cli");
    fireEvent.click(screen.getByRole("button", { name: /chip\.card\.viewInAbilities/ }));
    expect(actions.open).toHaveBeenCalled();
  });

  it("模式拦截写原因，「切到 Agent」先收卡再切档", () => {
    const onSwitch = vi.fn();
    const actions = renderCard(
      status({ level: "off", reason: CAPABILITY_REASON.MODE_BLOCKED, icon: "circleAlert" }),
      onSwitch,
    );
    expect(screen.getByTestId("capability-chip-card")).toHaveTextContent(
      "chip.card.status.modeBlocked",
    );
    fireEvent.click(screen.getByRole("button", { name: /composer\.capMenu\.fix\.switchAgent/ }));
    expect(actions.close).toHaveBeenCalled();
    expect(onSwitch).toHaveBeenCalled();
  });

  it("输入框里档位本身不给本地能力时，状态行写出当前模式名", () => {
    renderCard(status({ level: "off", reason: CAPABILITY_REASON.MODE_BLOCKED }), vi.fn(), {
      modeLabel: "Chat",
    });
    expect(screen.getByTestId("capability-chip-card")).toHaveTextContent(
      "chip.card.status.modeBlockedNamed:Chat",
    );
  });

  it("插件卡：插件 ID / 版本 / 接入方式三行", () => {
    renderPlugin({});
    const card = screen.getByTestId("capability-chip-card");
    expect(card).toHaveTextContent("chip.card.row.pluginId");
    expect(card).toHaveTextContent("demo.ppt");
    expect(card).toHaveTextContent("1.2.0");
    expect(card).toHaveTextContent("chip.card.row.access");
    expect(card).toHaveTextContent("chip.card.access.onDemand");
  });

  it("插件状态：已禁用给「去启用」，启用失败给「去处理」，正在启用没有按钮", () => {
    const off = (reason: CapabilityStatus["reason"]) => ({ level: "off" as const, reason });
    const disabled = renderPlugin(off(CAPABILITY_REASON.PLUGIN_DISABLED));
    expect(screen.getByTestId("capability-chip-card")).toHaveTextContent(
      "composer.capMenu.reason.plugin_disabled",
    );
    fireEvent.click(screen.getByRole("button", { name: /composer\.capMenu\.fix\.enable/ }));
    expect(disabled.open).toHaveBeenCalled();
    cleanup();
    const failed = renderPlugin(off(CAPABILITY_REASON.PLUGIN_FAILED));
    expect(screen.getByTestId("capability-chip-card")).toHaveTextContent(
      "composer.capMenu.reason.plugin_failed",
    );
    fireEvent.click(screen.getByRole("button", { name: /composer\.capMenu\.fix\.handle/ }));
    expect(failed.open).toHaveBeenCalled();
    cleanup();
    renderPlugin(off(CAPABILITY_REASON.PLUGIN_ENABLING));
    expect(screen.getByTestId("capability-chip-card")).toHaveTextContent(
      "composer.capMenu.reason.plugin_enabling",
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("模式拦截但没有 Agent 可切时不给按钮", () => {
    renderCard(status({ level: "off", reason: CAPABILITY_REASON.MODE_BLOCKED }));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("已移除：说明换成移除文案，不列键值，也没有去处理", () => {
    renderCard(status({ level: "off", reason: CAPABILITY_REASON.REMOVED }));
    const card = screen.getByTestId("capability-chip-card");
    expect(card).toHaveTextContent("chip.card.removedDesc");
    expect(card).not.toHaveTextContent("2.50.0");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
