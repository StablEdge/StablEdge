/**
 * 统计条并进筛选行（unslop 稿 11-07，Q390）：左边筛选带数字，右边一行安静的 meta。
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorAccountConfig } from "../../generated/commands";

const getMobileStatus = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) =>
      options?.count === undefined ? key : `${key}:${options.count}`,
  }),
}));
vi.mock("../../api/mobile", () => ({ getMobileStatus }));
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: vi.fn().mockResolvedValue(() => {}),
}));

import { RemoteControlToolbar } from "./RemoteControlToolbar";

const account = (id: string, patch: Partial<ConnectorAccountConfig> = {}) =>
  ({
    provider: "telegram",
    account_id: id,
    enabled: true,
    model_key: "m",
    outbound_peer_allowlist: [],
    ...patch,
  }) as unknown as ConnectorAccountConfig;

const context = (enabled = true) => ({
  config: {
    enabled,
    accounts: [
      account("a"),
      account("b", { model_key: undefined }),
      account("c", { enabled: false }),
    ],
  } as never,
  secretPresence: { a: true, b: true, c: true },
  accountCodes: new Map<string, string>(),
  connector: null,
});
const HEALTHY = { state: "healthy" } as never;

describe("RemoteControlToolbar", () => {
  beforeEach(() => {
    getMobileStatus.mockReset();
    getMobileStatus.mockResolvedValue({
      enabled: true,
      beta_enabled: true,
      devices: [{ online: true }, { online: false }],
    });
  });

  it("一行：筛选「全部 4 · 要处理 1 · 已停用 1」+ meta「连接服务 · 运行中 · 1 台手机在线」", async () => {
    const onFilter = vi.fn();
    render(
      <RemoteControlToolbar
        context={context()}
        connector={HEALTHY}
        filter="all"
        onFilter={onFilter}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("rc-filter-count-all")).toHaveTextContent("4"));
    expect(screen.getByTestId("rc-filter-count-issue")).toHaveTextContent("1");
    expect(screen.getByTestId("rc-filter-count-off")).toHaveTextContent("1");
    const group = screen.getByRole("group", { name: "channel.connections.filter" });
    expect(within(group).getAllByRole("button")).toHaveLength(3);
    fireEvent.click(within(group).getByRole("button", { name: /channel.filter.disabled/ }));
    expect(onFilter).toHaveBeenCalledWith("off");

    const meta = screen.getByTestId("rc-toolbar-meta");
    expect(meta).toHaveTextContent("channel.toolbar.service");
    expect(meta).toHaveTextContent("channel.toolbar.running");
    expect(meta).toHaveTextContent("channel.toolbar.phonesOnline:1");
    expect(meta.className).toContain("text-fg-muted");
    expect(meta.className).toContain("tabular-nums");
    // 没有旧的统计条和「连接」小节标题。
    expect(screen.queryByTestId("rc-overview")).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
    // 筛选行里没有红字、没有蓝字。
    const row = screen.getByTestId("rc-toolbar");
    expect(row.innerHTML).not.toMatch(/text-danger|text-brand/);
  });

  it("手机状态读不到：全部只数渠道卡（网格里也没有手机卡）", async () => {
    getMobileStatus.mockRejectedValue(new Error("boom"));
    render(
      <RemoteControlToolbar
        context={context()}
        connector={HEALTHY}
        filter="all"
        onFilter={vi.fn()}
      />,
    );
    await waitFor(() => expect(getMobileStatus).toHaveBeenCalled());
    expect(screen.getByTestId("rc-filter-count-all")).toHaveTextContent("3");
  });

  it("总开关关着：服务已停止，手机在线 0，没有「要处理」", async () => {
    render(
      <RemoteControlToolbar
        context={context(false)}
        connector={HEALTHY}
        filter="all"
        onFilter={vi.fn()}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("rc-filter-count-all")).toHaveTextContent("4"));
    expect(screen.queryByTestId("rc-filter-count-issue")).toBeNull();
    const meta = screen.getByTestId("rc-toolbar-meta");
    expect(meta).toHaveTextContent("channel.toolbar.stopped");
    expect(meta).toHaveTextContent("channel.toolbar.phonesOnline:0");
  });
});
