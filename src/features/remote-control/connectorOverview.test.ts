import { describe, expect, it } from "vitest";
import type { ChannelConfig, ConnectorStatus } from "../../generated/commands";
import { connectorDiagnostics, connectorSummary } from "./connectorOverview";

const status = (state: ConnectorStatus["state"], error_code: string | null = null) =>
  ({
    schema_version: 1,
    state,
    attempt: 0,
    pid: null,
    error_code,
    retryable: false,
    updated_at: 0,
  }) as ConnectorStatus;

describe("connectorSummary", () => {
  it("运行中：没有要处理的账号是绿的；有就转黄并带上数量，出错状态才给重试", () => {
    expect(connectorSummary(null, true, 0)).toBeNull();
    expect(connectorSummary(status("healthy"), true, 0)).toEqual({
      tone: "ok",
      labelKey: "channel.state.healthy",
      attention: 0,
      retry: false,
    });
    expect(connectorSummary(status("healthy"), true, 2)).toMatchObject({
      tone: "wait",
      labelKey: "channel.state.healthy",
      attention: 2,
    });
    expect(connectorSummary(status("failed"), true, 0)).toMatchObject({ tone: "bad", retry: true });
    expect(connectorSummary(status("backoff"), true, 0)?.retry).toBe(true);
  });

  it("开关开着、连接器没起来、宿主报了账号跳过：写「启动失败」而不是「已停止」", () => {
    expect(connectorSummary(status("stopped"), true, 1, true)).toEqual({
      tone: "bad",
      labelKey: "channel.state.failed",
      attention: 1,
      retry: true,
    });
    // 刚打开、还没启动过：没有跳过记录，仍是已停止。
    expect(connectorSummary(status("stopped"), true, 1, false)).toMatchObject({
      labelKey: "channel.state.stopped",
    });
  });

  it("开关关着：一律「未启用」，不报账号数", () => {
    expect(connectorSummary(status("stopped"), false, 3, true)).toEqual({
      tone: "off",
      labelKey: "channel.state.disabled",
      attention: 0,
      retry: false,
    });
  });
});

describe("connectorDiagnostics", () => {
  it("带上状态和账号概况，不带会话 id 与备注", () => {
    const config = {
      enabled: true,
      accounts: [
        {
          provider: "lark",
          account_id: "a",
          model_key: "m",
          outbound_peer_allowlist: [{ peer_id: "oc_secret", label: "老板" }],
        },
      ],
    } as unknown as ChannelConfig;
    const text = connectorDiagnostics(
      status("degraded", "CHANNEL_PROVIDER_LARK_AUTH_FAILED"),
      config,
    );
    expect(text).toContain("CHANNEL_PROVIDER_LARK_AUTH_FAILED");
    expect(text).toContain('"sessions": 1');
    expect(text).not.toContain("oc_secret");
    expect(text).not.toContain("老板");
  });
});
