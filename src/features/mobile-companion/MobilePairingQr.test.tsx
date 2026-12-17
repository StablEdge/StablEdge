import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MobilePairingCode } from "../../generated/commands";
import { QR_PAPER_CLASS } from "../../shared/ui/qrPaperStyles";

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  cancel: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../api/mobile", () => ({
  startMobilePairing: mocks.start,
  cancelMobilePairing: mocks.cancel,
}));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn().mockResolvedValue(() => {}),
}));

import { MobilePairingQr } from "./MobilePairingQr";

describe("MobilePairingQr（手机配对二维码）", () => {
  beforeEach(() => {
    const code = {
      uri: "stabledge://pair",
      svg: "<svg></svg>",
      hosts: ["192.0.2.1"],
      port: 1,
      relay_url: null,
    } as unknown as MobilePairingCode;
    mocks.start.mockReset().mockResolvedValue(code);
    mocks.cancel.mockReset().mockResolvedValue(undefined);
  });

  it("码画在共享的二维码纸面上：白纸黑码，不继承浅色前景", async () => {
    render(<MobilePairingQr allowed />);
    const qr = await screen.findByLabelText("channel.mobile.qrAlt");
    const box = qr.parentElement as HTMLElement;
    for (const cls of QR_PAPER_CLASS.split(" ")) {
      expect(box.classList).toContain(cls);
    }
    expect(box.className).not.toMatch(/(^|\s)text-fg(\s|$)/);
  });

  it("有短码时默认显示短码，按钮切回旧版 App 用的完整码再切回来，不重新取码", async () => {
    mocks.start.mockResolvedValue({
      uri: "stabledge://pair?v=2",
      svg: "<svg data-kind='v2'></svg>",
      hosts: ["192.0.2.1"],
      port: 1,
      relay_url: null,
      short_uri: "stabledge://pair?v=3",
      short_svg: "<svg data-kind='short'></svg>",
      short_min_app: "1.1",
    } as unknown as MobilePairingCode);
    render(<MobilePairingQr allowed />);
    const qr = await screen.findByLabelText("channel.mobile.qrAlt");
    expect(qr.querySelector("svg")?.dataset.kind).toBe("short");
    fireEvent.click(screen.getByText("channel.mobile.legacyQr"));
    expect(qr.querySelector("svg")?.dataset.kind).toBe("v2");
    fireEvent.click(screen.getByText("channel.mobile.shortQr"));
    expect(qr.querySelector("svg")?.dataset.kind).toBe("short");
    expect(mocks.start).toHaveBeenCalledTimes(1);
  });

  it("没有短码（宿主出不了）时直接显示完整码，不出切换按钮", async () => {
    render(<MobilePairingQr allowed />);
    await screen.findByLabelText("channel.mobile.qrAlt");
    expect(screen.queryByText("channel.mobile.legacyQr")).toBeNull();
  });
});
