import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  poll: vi.fn(),
  cancel: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../api/channel", () => ({
  startWechatQr: mocks.start,
  pollWechatQr: mocks.poll,
  cancelWechatQr: mocks.cancel,
}));

import { QR_PAPER_CLASS } from "../../shared/ui/qrPaperStyles";
import { WechatQrStep } from "./WechatQrStep";

describe("WechatQrStep（微信扫码这一屏）", () => {
  beforeEach(() => {
    mocks.start.mockReset().mockResolvedValue({ session_id: "s-1", svg: "<svg></svg>" });
    // 轮询一直挂着不返回，测试只看首屏。
    mocks.poll.mockReset().mockReturnValue(new Promise(() => {}));
    mocks.cancel.mockReset().mockResolvedValue(undefined);
  });

  it("码点用纸面墨色画在白纸上：深色皮肤下 currentColor 不会继承浅色前景", async () => {
    render(<WechatQrStep onConfirmed={vi.fn()} />);
    const qr = await screen.findByLabelText("channel.flow.wechat.qrAlt");
    const box = qr.parentElement as HTMLElement;
    expect(box.className).toContain("bg-preview-paper");
    expect(box.className).toContain("text-preview-ink");
    expect(box.className).not.toMatch(/(^|\s)text-fg(\s|$)/);
    await waitFor(() => expect(mocks.poll).toHaveBeenCalledWith("s-1", null));
  });

  it("容器用共享的二维码纸面常量：QR_PAPER_CLASS 的每个类都在", async () => {
    render(<WechatQrStep onConfirmed={vi.fn()} />);
    const qr = await screen.findByLabelText("channel.flow.wechat.qrAlt");
    const box = qr.parentElement as HTMLElement;
    for (const cls of QR_PAPER_CLASS.split(" ")) {
      expect(box.classList).toContain(cls);
    }
    await waitFor(() => expect(mocks.poll).toHaveBeenCalled());
  });
});
