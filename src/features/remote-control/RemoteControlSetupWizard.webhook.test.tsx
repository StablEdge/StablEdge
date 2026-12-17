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

const URL_LABEL = "channel.wizard.secretLabel.webhook";

function fillWebhookForm(url: string) {
  const view = render(<RemoteControlSetupWizard onClose={vi.fn()} onConfigured={vi.fn()} />);
  fireEvent.click(view.getByRole("button", { name: /channel\.flow\.webhook\.name/ }));
  fireEvent.change(view.getByLabelText("channel.wizard.accountLabel.webhook"), {
    target: { value: "ops-hook" },
  });
  fireEvent.change(view.getByLabelText("channel.model.label"), {
    target: { value: "deepseek-flash" },
  });
  fireEvent.change(view.getByLabelText(URL_LABEL), { target: { value: url } });
  return view;
}

describe("RemoteControlSetupWizard · Webhook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createAccount.mockResolvedValue({ enabled: true, accounts: [] });
    mocks.restartConnector.mockResolvedValue({ state: "healthy" });
  });

  it("接收地址是明文的整行文本框，不是密码框", () => {
    const { getByLabelText } = fillWebhookForm("");
    const input = getByLabelText(URL_LABEL);
    expect(input.tagName).toBe("TEXTAREA");
    expect(input).not.toHaveAttribute("type", "password");
  });

  it("地址格式不对时标红、写出原因，测试和保存都不可点", () => {
    const { getByLabelText, getByRole, getByText } = fillWebhookForm("example.com/hook");
    expect(getByLabelText(URL_LABEL)).toHaveAttribute("aria-invalid", "true");
    expect(getByText("channel.wizard.webhookUrlInvalid")).toBeTruthy();
    expect(getByRole("button", { name: "channel.test.run" })).toBeDisabled();
    expect(getByRole("button", { name: "channel.wizard.skipTest" })).toBeDisabled();
  });

  it("合格地址不提示，照常建号，交上去的凭据就是这个地址", async () => {
    const { getByRole, queryByText } = fillWebhookForm("https://example.com/hook");
    expect(queryByText("channel.wizard.webhookUrlInvalid")).toBeNull();
    fireEvent.click(getByRole("button", { name: "channel.wizard.skipTest" }));
    await waitFor(() => {
      expect(mocks.createAccount).toHaveBeenCalledWith(
        expect.objectContaining({ provider: "webhook", account_id: "ops-hook" }),
        "https://example.com/hook",
      );
    });
  });
});
