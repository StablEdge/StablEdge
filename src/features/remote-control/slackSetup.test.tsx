import { fireEvent, render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TFunction } from "i18next";

const mocks = vi.hoisted(() => ({
  createAccount: vi.fn(),
  restartConnector: vi.fn(),
  writeText: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../api/channel", () => ({
  createChannelAccount: mocks.createAccount,
  restartConnector: mocks.restartConnector,
  createWechatAccount: vi.fn(),
  startWechatQr: vi.fn(),
  pollWechatQr: vi.fn(),
  cancelWechatQr: vi.fn(),
  getPendingPeers: vi.fn(() => Promise.resolve([])),
}));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));
vi.mock("../../platform/shell", () => ({ openExternal: vi.fn() }));
vi.mock("../../stores/modelStore", () => ({
  useModelStore: (sel: (s: Record<string, unknown>) => unknown) => sel({ models: [] }),
}));
vi.mock("./ConnectionModelField", () => ({
  ConnectionModelField: ({ onChange }: { onChange: (modelKey: string) => void }) => (
    <select aria-label="channel.model.label" onChange={(event) => onChange(event.target.value)}>
      <option value="" />
      <option value="deepseek-flash">deepseek-flash</option>
    </select>
  ),
}));

import { CHANNEL_ERROR_LABEL_KEYS, channelErrorLabel } from "./channelErrorLabel";
import { OFFERED_CHANNELS } from "./channelCatalog";
import { RemoteControlSetupWizard } from "./RemoteControlSetupWizard";
import {
  SLACK_BOT_EVENTS,
  SLACK_BOT_SCOPES,
  SLACK_MANIFEST_JSON,
  composeSlackSecret,
} from "./slackManifest";

const APP_TOKEN = "xapp-1-A0-abc";
const BOT_TOKEN = "xoxb-123-abc";

describe("slackManifest", () => {
  it("清单开 Socket Mode、不填回调地址，只订 @ 与私信", () => {
    const manifest = JSON.parse(SLACK_MANIFEST_JSON);
    expect(manifest.settings.socket_mode_enabled).toBe(true);
    expect(manifest.settings.event_subscriptions.request_url).toBeUndefined();
    expect(manifest.settings.event_subscriptions.bot_events).toEqual([...SLACK_BOT_EVENTS]);
    expect(manifest.oauth_config.scopes.bot).toEqual([...SLACK_BOT_SCOPES]);
    expect(manifest.oauth_config.scopes.bot).toContain("chat:write");
  });

  it("两个令牌齐全且前缀正确才拼出凭据", () => {
    expect(
      JSON.parse(composeSlackSecret({ appToken: ` ${APP_TOKEN} `, botToken: BOT_TOKEN })),
    ).toEqual({ app_token: APP_TOKEN, bot_token: BOT_TOKEN });
    expect(composeSlackSecret({ appToken: APP_TOKEN, botToken: "" })).toBe("");
    expect(composeSlackSecret({ appToken: "xoxp-user", botToken: BOT_TOKEN })).toBe("");
    expect(composeSlackSecret({ appToken: "xapp-", botToken: BOT_TOKEN })).toBe("");
  });
});

describe("channelErrorLabel", () => {
  const t = ((key: string) => `t:${key}`) as unknown as TFunction;

  it("网络不可达与令牌失效给出不同文案并保留原码", () => {
    const network = channelErrorLabel("CHANNEL_PROVIDER_NETWORK_UNREACHABLE", t);
    const auth = channelErrorLabel("CHANNEL_PROVIDER_AUTH_FAILED", t);
    expect(network).toBe(
      "t:channel.errorCode.networkUnreachable (CHANNEL_PROVIDER_NETWORK_UNREACHABLE)",
    );
    expect(auth).toContain("channel.errorCode.authFailed");
    expect(network).not.toBe(auth);
  });

  it("不认得的码原样显示", () => {
    expect(channelErrorLabel("CHANNEL_SOMETHING_ELSE", t)).toBe("CHANNEL_SOMETHING_ELSE");
  });

  it("映射的码都是通用名，不带渠道名", () => {
    for (const code of Object.keys(CHANNEL_ERROR_LABEL_KEYS)) {
      expect(code).toMatch(/^CHANNEL_(PROVIDER|PROXY)_/);
      expect(code.toLowerCase()).not.toContain("slack");
    }
  });
});

describe("Slack 向导", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: mocks.writeText },
    });
    mocks.writeText.mockResolvedValue(undefined);
    mocks.createAccount.mockResolvedValue({ enabled: true, accounts: [] });
    mocks.restartConnector.mockResolvedValue({ state: "healthy" });
  });

  const openSlack = () => {
    const view = render(<RemoteControlSetupWizard onClose={vi.fn()} onConfigured={vi.fn()} />);
    fireEvent.click(view.getByRole("button", { name: /channel\.flow\.slack\.name/ }));
    return view;
  };

  it("对外提供 Slack 新建入口", () => {
    expect(OFFERED_CHANNELS.some((entry) => entry.kind === "slack")).toBe(true);
  });

  it("可复制应用清单", async () => {
    const { getByRole } = openSlack();
    fireEvent.click(getByRole("button", { name: "channel.flow.slack.copyManifest" }));
    await waitFor(() => expect(mocks.writeText).toHaveBeenCalledWith(SLACK_MANIFEST_JSON));
  });

  it("前缀错误时提示并停在本步，两令牌齐全后合成 JSON 凭据建号", async () => {
    const { getByRole, getByLabelText, getByText } = openSlack();
    fireEvent.change(getByLabelText("channel.wizard.accountLabel.slack"), {
      target: { value: "A0123" },
    });
    fireEvent.change(getByLabelText("channel.model.label"), {
      target: { value: "deepseek-flash" },
    });
    fireEvent.change(getByLabelText("channel.wizard.slack.appToken"), {
      target: { value: "xoxp-user-token" },
    });
    fireEvent.change(getByLabelText("channel.wizard.slack.botToken"), {
      target: { value: BOT_TOKEN },
    });
    expect(getByText("channel.wizard.slack.prefixHint")).toBeTruthy();
    expect(getByRole("button", { name: "channel.wizard.skipTest" })).toBeDisabled();
    expect(getByRole("button", { name: "channel.test.run" })).toBeDisabled();

    fireEvent.change(getByLabelText("channel.wizard.slack.appToken"), {
      target: { value: APP_TOKEN },
    });
    fireEvent.click(getByRole("button", { name: "channel.wizard.skipTest" }));

    await waitFor(() => expect(mocks.createAccount).toHaveBeenCalledTimes(1));
    const [account, secret] = mocks.createAccount.mock.calls[0];
    expect(account).toEqual(expect.objectContaining({ provider: "slack", account_id: "A0123" }));
    expect(JSON.parse(secret)).toEqual({ app_token: APP_TOKEN, bot_token: BOT_TOKEN });
  });
});
