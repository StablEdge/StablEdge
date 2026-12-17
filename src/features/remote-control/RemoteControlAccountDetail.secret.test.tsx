import { fireEvent, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../api/channel", () => ({
  getAccountInboundStatus: vi.fn().mockResolvedValue([]),
  getConnectorStatus: vi.fn().mockResolvedValue(null),
  restartConnector: vi.fn().mockResolvedValue(null),
}));
vi.mock("./ConnectionModelField", () => ({
  ConnectionModelField: () => <div data-testid="model-field" />,
}));

import { SLACK, TELEGRAM, WEBHOOK, health, renderDetail } from "./accountDetailTestHarness";

const APP = "channel.wizard.slack.appToken";
const BOT = "channel.wizard.slack.botToken";
const SAVE = { name: "channel.saveSecret" };

// A7：宿主只收 Slack 两枚令牌拼成的那一份凭据，详情里改凭据要和向导用同一组输入框。
describe("账号详情：改凭据", () => {
  it("Slack 给两个令牌框，两枚都合格才能保存，交上去的是拼好的一份凭据", async () => {
    const { detail, onSaveSecret } = renderDetail(SLACK, health({}));
    expect(detail.queryByLabelText("channel.secret")).toBeNull();
    expect(detail.getByText("channel.detail.secretKeepBoth")).toBeTruthy();
    const app = detail.getByLabelText(APP) as HTMLInputElement;
    const bot = detail.getByLabelText(BOT) as HTMLInputElement;
    expect(app.type).toBe("password");
    expect(bot.type).toBe("password");
    const save = detail.getByRole("button", SAVE);
    expect(save).toBeDisabled();

    fireEvent.change(app, { target: { value: "xapp-1-A" } });
    expect(save).toBeDisabled();
    fireEvent.change(bot, { target: { value: "xoxp-user-token" } });
    expect(save).toBeDisabled();
    expect(detail.getByRole("alert")).toHaveTextContent("channel.wizard.slack.prefixHint");

    fireEvent.change(bot, { target: { value: "xoxb-2-B" } });
    expect(save).not.toBeDisabled();
    fireEvent.click(save);
    await waitFor(() => expect(onSaveSecret).toHaveBeenCalledTimes(1));
    expect(JSON.parse(onSaveSecret.mock.calls[0][0])).toEqual({
      app_token: "xapp-1-A",
      bot_token: "xoxb-2-B",
    });
    // 保存成功后两个框都清空，不留令牌在界面上。
    await waitFor(() => expect((detail.getByLabelText(APP) as HTMLInputElement).value).toBe(""));
    expect((detail.getByLabelText(BOT) as HTMLInputElement).value).toBe("");
    expect(detail.getByRole("button", SAVE)).toBeDisabled();
  });

  it("Slack 还没存过凭据时不写「已保存」", () => {
    const { detail } = renderDetail(SLACK, health({}), { secretPresent: false });
    expect(detail.queryByText("channel.detail.secretKeepBoth")).toBeNull();
    expect(detail.getByLabelText(APP)).toBeTruthy();
  });

  it("其它填凭据的渠道仍是一个密码框", async () => {
    const { detail, onSaveSecret } = renderDetail(TELEGRAM, health({}));
    expect(detail.queryByLabelText(APP)).toBeNull();
    const input = detail.getByLabelText("channel.secret") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "123:abc" } });
    fireEvent.click(detail.getByRole("button", SAVE));
    await waitFor(() => expect(onSaveSecret).toHaveBeenCalledWith("123:abc"));
    await waitFor(() => expect(input.value).toBe(""));
  });

  it("密码框可以切换显示，只改显示不改值", () => {
    const { detail } = renderDetail(TELEGRAM, health({}));
    const input = detail.getByLabelText("channel.secret") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "123:abc" } });
    expect(input.type).toBe("password");
    fireEvent.click(detail.getByRole("button", { name: "secretInput.show" }));
    expect(input.type).toBe("text");
    expect(input.value).toBe("123:abc");
  });

  it("Webhook 的接收地址明文整行显示，格式不对时标红且不能保存", async () => {
    const { detail, onSaveSecret } = renderDetail(WEBHOOK, health({}));
    expect(detail.queryByLabelText("channel.secret")).toBeNull();
    const input = detail.getByLabelText("channel.wizard.secretLabel.webhook");
    expect(input.tagName).toBe("TEXTAREA");
    const save = detail.getByRole("button", SAVE);

    fireEvent.change(input, { target: { value: "example.com/hook" } });
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(detail.getByText("channel.wizard.webhookUrlInvalid")).toBeTruthy();
    expect(save).toBeDisabled();

    fireEvent.change(input, { target: { value: "https://example.com/hook" } });
    expect(input).toHaveAttribute("aria-invalid", "false");
    expect(detail.queryByText("channel.wizard.webhookUrlInvalid")).toBeNull();
    fireEvent.click(save);
    await waitFor(() => expect(onSaveSecret).toHaveBeenCalledWith("https://example.com/hook"));
  });
});
