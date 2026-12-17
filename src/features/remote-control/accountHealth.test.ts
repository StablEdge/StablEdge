import { describe, expect, it } from "vitest";
import type {
  ChannelConfig,
  ConnectorAccountConfig,
  ConnectorStatus,
  PendingPeer,
} from "../../generated/commands";
import { CHANNEL_ACCOUNT_ERROR } from "../../platform/channelAccountErrorCodes";
import {
  accountHealth,
  attentionCount,
  healthOf,
  startBlocked,
  type AccountHealthInput,
} from "./accountHealth";
import { accountInboundKey } from "./useAccountInboundMissing";

const account = (patch: Partial<ConnectorAccountConfig> = {}): ConnectorAccountConfig =>
  ({
    provider: "lark",
    account_id: "bot",
    enabled: true,
    model_key: "m",
    outbound_peer_allowlist: [],
    ...patch,
  }) as ConnectorAccountConfig;

const input = (patch: Partial<AccountHealthInput> = {}): AccountHealthInput => ({
  account: account(),
  masterEnabled: true,
  secretPresent: true,
  code: undefined,
  pending: 0,
  ...patch,
});

describe("accountHealth：四种标签", () => {
  it("一切正常 → 正常", () => {
    expect(accountHealth(input())).toMatchObject({ tag: "ok", problem: null, action: null });
  });

  it("Webhook 只出不进 → 只发送", () => {
    const webhook = account({ provider: "webhook" });
    expect(accountHealth(input({ account: webhook })).tag).toBe("sendOnly");
  });

  it("缺凭据 / 要重新授权 → 要处理；缺模型 → 未配置完 + 选模型", () => {
    expect(accountHealth(input({ secretPresent: false }))).toMatchObject({
      tag: "attention",
      problem: "secretMissing",
      action: "credential",
    });
    // 凭据存在性还没查到时，以宿主给的跳过原因为准。
    const missing = CHANNEL_ACCOUNT_ERROR.CHANNEL_ACCOUNT_CREDENTIAL_MISSING;
    expect(accountHealth(input({ code: missing, secretPresent: undefined }))).toMatchObject({
      tag: "attention",
      problem: "secretMissing",
    });
    const reauth = CHANNEL_ACCOUNT_ERROR.CHANNEL_ACCOUNT_NEEDS_REAUTH;
    expect(accountHealth(input({ code: reauth, secretPresent: false }))).toMatchObject({
      tag: "attention",
      problem: "needsReauth",
      action: "credential",
    });
    expect(accountHealth(input({ account: account({ model_key: null }) }))).toMatchObject({
      tag: "setup",
      problem: "modelMissing",
      action: "model",
    });
  });

  it("扫码渠道要重新授权时给「重新扫码」", () => {
    const wechat = account({ provider: "wechat" });
    expect(
      accountHealth(
        input({
          account: wechat,
          code: CHANNEL_ACCOUNT_ERROR.CHANNEL_ACCOUNT_NEEDS_REAUTH,
          secretPresent: false,
        }),
      ),
    ).toMatchObject({ tag: "attention", action: "rescan" });
  });

  it("启动失败 / 收消息连接断开 → 连不上；平台拒绝凭据 → 登录失效，只给更新凭据、不给重试", () => {
    expect(
      accountHealth(input({ code: CHANNEL_ACCOUNT_ERROR.CHANNEL_ACCOUNT_START_FAILED })),
    ).toMatchObject({ tag: "unreachable", problem: "startFailed", action: null });
    expect(accountHealth(input({ code: "CHANNEL_PROVIDER_LARK_CONNECT_FAILED" }))).toMatchObject({
      tag: "unreachable",
      problem: "unreachable",
      action: null,
    });
    expect(accountHealth(input({ code: "CHANNEL_PROVIDER_LARK_AUTH_FAILED" }))).toMatchObject({
      tag: "expired",
      problem: "expired",
      action: "credential",
      retry: false,
    });
  });

  it("账号停用 → 已停用 + 启用；总开关关着 → 已暂停、不给动作；都不报凭据问题", () => {
    expect(
      accountHealth(input({ account: account({ enabled: false }), secretPresent: false })),
    ).toMatchObject({ tag: "disabled", problem: null, action: "enable", pending: 0 });
    expect(
      accountHealth(
        input({ masterEnabled: false, secretPresent: false, account: account({ enabled: false }) }),
      ),
    ).toMatchObject({ tag: "paused", problem: null, action: null, pending: 0 });
    expect(accountHealth(input({ masterEnabled: false, secretPresent: false }))).toMatchObject({
      tag: "paused",
      problem: null,
      action: null,
      retry: false,
    });
  });

  it("刚补上凭据、宿主还挂着上次的缺凭据码时，以现在的凭据为准", () => {
    expect(
      accountHealth(input({ code: CHANNEL_ACCOUNT_ERROR.CHANNEL_ACCOUNT_CREDENTIAL_MISSING })).tag,
    ).toBe("ok");
    expect(
      accountHealth(input({ code: CHANNEL_ACCOUNT_ERROR.CHANNEL_ACCOUNT_NEEDS_REAUTH })).tag,
    ).toBe("ok");
  });

  it("正常但有待批准会话（先问我）：标签仍是正常，提示条给「去放行」，不算要处理", () => {
    const manual = account({ peer_approval: "manual" });
    expect(accountHealth(input({ account: manual, pending: 2 }))).toMatchObject({
      tag: "ok",
      action: "approve",
      pending: 2,
    });
  });

  it("自动放行（含缺省的老配置）不给「去放行」", () => {
    for (const peer_approval of ["auto", undefined] as const) {
      expect(
        accountHealth(input({ account: account({ peer_approval }), pending: 2 })),
      ).toMatchObject({ tag: "ok", action: null, pending: 0 });
    }
  });
});

describe("连接器整体降级投到卡片上（回归：微信 token 过期却显示正常）", () => {
  const connector = (state: ConnectorStatus["state"], error_code: string | null) =>
    ({
      schema_version: 1,
      state,
      attempt: 0,
      pid: null,
      error_code,
      retryable: false,
      updated_at: 0,
    }) as ConnectorStatus;
  const config = {
    enabled: true,
    accounts: [
      account({ account_id: "wx", provider: "wechat" }),
      account({ account_id: "lk", provider: "lark" }),
    ],
  } as ChannelConfig;
  const [wechat, lark] = config.accounts!;
  const STALE = "CHANNEL_PROVIDER_WECHAT_TOKEN_STALE";

  it("连接器报 degraded + 微信 token 过期、账本里没有账号条目：微信卡片是登录失效 + 重新扫码，不是正常", () => {
    const context = {
      config,
      secretPresence: { wx: true, lk: true },
      accountCodes: new Map<string, string>(),
      connector: connector("degraded", STALE),
    };
    expect(healthOf(wechat, context)).toMatchObject({
      tag: "expired",
      problem: "expired",
      code: STALE,
      action: "rescan",
      retry: false,
    });
    // 码里带着渠道名：只投到这个渠道的卡片上，飞书照常。
    expect(healthOf(lark, context)).toMatchObject({ tag: "ok", problem: null });
    expect(attentionCount(context)).toBe(1);
  });

  it("定位不到渠道的整体错误：投到所有启用的卡片上", () => {
    const context = {
      config,
      secretPresence: { wx: true, lk: true },
      connector: connector("degraded", "CHANNEL_PROVIDER_TRANSPORT_FAILED"),
    };
    for (const item of config.accounts!) {
      expect(healthOf(item, context)).toMatchObject({
        tag: "unreachable",
        code: "CHANNEL_PROVIDER_TRANSPORT_FAILED",
        retry: true,
      });
    }
  });

  it("整体错误码已经记在某个账号上时不再摊到别的卡片", () => {
    const context = {
      config,
      secretPresence: { wx: true, lk: true },
      accountCodes: new Map([
        [accountInboundKey("lark", "lk"), "CHANNEL_PROVIDER_LARK_CONNECT_FAILED"],
      ]),
      connector: connector("degraded", "CHANNEL_PROVIDER_LARK_CONNECT_FAILED"),
    };
    expect(healthOf(wechat, context)).toMatchObject({ tag: "ok" });
    expect(healthOf(lark, context)).toMatchObject({ tag: "unreachable" });
  });

  it("正在启动显示连接中；等待重试显示连接中并给原因与重试；健康时照常", () => {
    const base = { config, secretPresence: { wx: true, lk: true } };
    expect(healthOf(wechat, { ...base, connector: connector("starting", null) })).toMatchObject({
      tag: "connecting",
      problem: null,
      retry: false,
    });
    expect(
      healthOf(wechat, {
        ...base,
        connector: connector("backoff", "CHANNEL_PROVIDER_UNAVAILABLE"),
      }),
    ).toMatchObject({ tag: "connecting", problem: "unreachable", retry: true });
    expect(healthOf(wechat, { ...base, connector: connector("healthy", null) }).tag).toBe("ok");
  });

  it("总开关关着时连接器状态不投到卡片上", () => {
    const off = { ...config, enabled: false } as ChannelConfig;
    const context = {
      config: off,
      secretPresence: { wx: true },
      connector: connector("degraded", STALE),
    };
    expect(healthOf(wechat, context)).toMatchObject({ tag: "paused", problem: null });
  });
});

describe("attentionCount / startBlocked", () => {
  const config = {
    enabled: true,
    accounts: [
      account({ account_id: "a", peer_approval: "manual" }),
      account({ account_id: "b", provider: "wechat" }),
      account({ account_id: "c", enabled: false }),
    ],
  } as ChannelConfig;
  const codes = new Map([
    [accountInboundKey("wechat", "b"), CHANNEL_ACCOUNT_ERROR.CHANNEL_ACCOUNT_NEEDS_REAUTH],
    // 同名不同渠道不串号。
    [accountInboundKey("telegram", "a"), "CHANNEL_PROVIDER_AUTH_FAILED"],
  ]);
  const pending = [{ provider: "lark", account_id: "a" }] as PendingPeer[];

  it("只数要处理和连不上；停用账号和待批准不算", () => {
    const secretPresence = { a: true, b: false, c: false };
    const context = { config, secretPresence, accountCodes: codes, pending };
    expect(attentionCount(context)).toBe(1);
    expect(healthOf(config.accounts![0], context)).toMatchObject({ tag: "ok", pending: 1 });
  });

  it("只有宿主报了启动跳过码才算「启动失败」", () => {
    expect(startBlocked(codes)).toBe(true);
    expect(startBlocked(new Map([["lark:a", "CHANNEL_PROVIDER_LARK_CONNECT_FAILED"]]))).toBe(false);
    expect(startBlocked(undefined)).toBe(false);
  });
});
