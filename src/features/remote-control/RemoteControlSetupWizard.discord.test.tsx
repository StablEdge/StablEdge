import { fireEvent, render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createAccount: vi.fn(),
  restartConnector: vi.fn(),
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

import { RemoteControlSetupWizard } from "./RemoteControlSetupWizard";

function fillDiscordForm(proxy: string) {
  const view = render(<RemoteControlSetupWizard onClose={vi.fn()} onConfigured={vi.fn()} />);
  fireEvent.click(view.getByRole("button", { name: /channel\.flow\.discord\.name/ }));
  fireEvent.change(view.getByLabelText("channel.wizard.accountLabel.discord"), {
    target: { value: "1234567890" },
  });
  fireEvent.change(view.getByLabelText("channel.wizard.secretLabel.discord"), {
    target: { value: "bot-token" },
  });
  fireEvent.change(view.getByLabelText("channel.model.label"), {
    target: { value: "deepseek-flash" },
  });
  fireEvent.change(view.getByLabelText("channel.proxy.label"), { target: { value: proxy } });
  return view;
}

describe("RemoteControlSetupWizard · Discord", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createAccount.mockResolvedValue({ enabled: true, accounts: [] });
    mocks.restartConnector.mockResolvedValue({ state: "healthy" });
  });

  it("creates the account with the proxy it was given", async () => {
    const { getByRole } = fillDiscordForm(" socks5://127.0.0.1:1080 ");
    fireEvent.click(getByRole("button", { name: "channel.wizard.skipTest" }));
    await waitFor(() => {
      expect(mocks.createAccount).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: "discord",
          account_id: "1234567890",
          proxy_url: "socks5://127.0.0.1:1080",
        }),
        "bot-token",
      );
    });
  });

  it("an empty proxy means following the system proxy", async () => {
    const { getByRole } = fillDiscordForm("");
    fireEvent.click(getByRole("button", { name: "channel.wizard.skipTest" }));
    await waitFor(() => {
      expect(mocks.createAccount).toHaveBeenCalledWith(
        expect.objectContaining({ provider: "discord", proxy_url: null }),
        "bot-token",
      );
    });
  });

  it("a proxy with credentials blocks the next step", () => {
    const { getByRole, getByText } = fillDiscordForm("http://user:pass@127.0.0.1:7890");
    expect(getByRole("button", { name: "channel.test.run" })).toBeDisabled();
    expect(getByRole("button", { name: "channel.wizard.skipTest" })).toBeDisabled();
    expect(getByText("channel.proxy.invalid")).toBeTruthy();
  });
});
