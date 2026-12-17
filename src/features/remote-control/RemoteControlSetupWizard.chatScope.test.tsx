import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// 主测试文件已在行数基线上限，向导第 1 步的「支持群」标注单独成文件。
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));
vi.mock("../../api/channel", () => ({
  createChannelAccount: vi.fn(),
  restartConnector: vi.fn(),
  createWechatAccount: vi.fn(),
  startWechatQr: vi.fn(),
  pollWechatQr: vi.fn(),
  cancelWechatQr: vi.fn(),
}));
vi.mock("../../platform/shell", () => ({ openExternal: vi.fn() }));
vi.mock("../../stores/modelStore", () => ({
  useModelStore: (sel: (s: Record<string, unknown>) => unknown) => sel({ models: [] }),
}));
vi.mock("./ConnectionModelField", () => ({ ConnectionModelField: () => null }));

import { RemoteControlSetupWizard } from "./RemoteControlSetupWizard";

describe("RemoteControlSetupWizard 第 1 步对话范围", () => {
  it("选渠道时按 provider 的「支持群」标明群和私聊 / 只能一对一 / 只发不收", () => {
    const { getByRole } = render(
      <RemoteControlSetupWizard onClose={vi.fn()} onConfigured={vi.fn()} />,
    );
    expect(
      getByRole("button", { name: /channel\.flow\.lark\.name.*channel\.chatScope\.group/ }),
    ).toBeTruthy();
    expect(
      getByRole("button", { name: /channel\.flow\.wechat\.name.*channel\.chatScope\.dmOnly/ }),
    ).toBeTruthy();
    expect(
      getByRole("button", { name: /channel\.flow\.webhook\.name.*channel\.chatScope\.sendOnly/ }),
    ).toBeTruthy();
  });
});
