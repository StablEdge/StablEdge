/**
 * 筛选行的三个数和网格里实际显示的卡数对得上（unslop 稿 11-07，Q390）。
 * 口径：全部 = 手机卡 + 渠道卡；要处理 = needsAction（断开 + 未配完，不含待放行）；已停用 = 停用数。
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ConnectorAccountConfig } from "../../generated/commands";
import type { AccountHealthContext } from "./accountHealth";
import { accountFilterCounts, visibleFilters } from "./accountFilterCounts";
import { accountInboundKey } from "./useAccountInboundMissing";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { RemoteControlAccountGrid, type AccountFilter } from "./RemoteControlAccountGrid";

const account = (id: string, patch: Partial<ConnectorAccountConfig> = {}) =>
  ({
    provider: "telegram",
    account_id: id,
    enabled: true,
    model_key: "m",
    outbound_peer_allowlist: [],
    peer_approval: "manual",
    ...patch,
  }) as unknown as ConnectorAccountConfig;

/** 稿里的那一组：正常、登录失效、连不上、没选模型、正常（有待放行）、只发送、停用。 */
const ACCOUNTS = [
  account("ok"),
  account("expired"),
  account("unreachable"),
  account("nomodel", { model_key: undefined }),
  account("pending"),
  { ...account("hook"), provider: "webhook" } as ConnectorAccountConfig,
  account("off", { enabled: false }),
];

const context = (enabled = true): AccountHealthContext => ({
  config: { enabled, accounts: ACCOUNTS } as never,
  secretPresence: Object.fromEntries(ACCOUNTS.map((a) => [a.account_id, true])),
  accountCodes: new Map([
    [accountInboundKey("telegram", "expired"), "CHANNEL_PROVIDER_AUTH_FAILED"],
    [accountInboundKey("telegram", "unreachable"), "CHANNEL_PROVIDER_NETWORK_UNREACHABLE"],
  ]),
  pending: [{ provider: "telegram", account_id: "pending" } as never],
  connector: null,
});

function gridCount(filter: AccountFilter, ctx: AccountHealthContext): number {
  const { unmount } = render(
    <RemoteControlAccountGrid
      context={ctx}
      filter={filter}
      leading={<div data-testid="mobile" />}
      onOpen={vi.fn()}
      onIntent={vi.fn()}
    />,
  );
  const count = screen.getByTestId("rc-grid").children.length;
  unmount();
  return count;
}

describe("accountFilterCounts", () => {
  it("稿里的一组：全部 8 = 1 手机 + 7 渠道，要处理 3（失效、连不上、没选模型），已停用 1", () => {
    const counts = accountFilterCounts(context(), true);
    expect(counts).toEqual({ all: 8, issue: 3, off: 1 });
  });

  it("三个数和网格里实际渲染的卡数一一对应", () => {
    const ctx = context();
    const counts = accountFilterCounts(ctx, true);
    for (const filter of ["all", "issue", "off"] as const) {
      expect(gridCount(filter, ctx), filter).toBe(counts[filter]);
    }
  });

  it("待放行不算要处理", () => {
    const ctx: AccountHealthContext = {
      ...context(),
      accountCodes: new Map(),
      config: { enabled: true, accounts: [account("pending")] } as never,
    };
    expect(accountFilterCounts(ctx, false)).toEqual({ all: 1, issue: 0, off: 0 });
  });

  it("没有手机卡时全部只数渠道卡", () => {
    expect(accountFilterCounts(context(), false).all).toBe(7);
  });

  it("总开关关着：全部卡片都是「已暂停」，要处理为 0，已停用照数", () => {
    expect(accountFilterCounts(context(false), true)).toEqual({ all: 8, issue: 0, off: 1 });
  });

  it("要处理 / 已停用 0 时不出现；正选着的那个保留", () => {
    expect(visibleFilters({ all: 3, issue: 0, off: 0 }, "all")).toEqual(["all"]);
    expect(visibleFilters({ all: 3, issue: 2, off: 1 }, "all")).toEqual(["all", "issue", "off"]);
    expect(visibleFilters({ all: 3, issue: 0, off: 0 }, "issue")).toEqual(["all", "issue"]);
  });
});
