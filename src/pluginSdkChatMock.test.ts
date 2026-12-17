import { afterEach, describe, expect, it, vi } from "vitest";

import { installMockPlugin } from "../plugin/sdk/mock";
import { MOCK_CHAT_ERROR } from "../plugin/sdk/mockChat";

const DOWN = { pointerId: 1, clientX: 0, clientY: 0 } as PointerEvent;

describe("plugin SDK mock: chat.startChipDrag", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("默认 inserted=false；onChipDrag 决定结局并收到包裹字段", async () => {
    vi.stubGlobal("navigator", { language: "zh-CN" });
    vi.stubGlobal("window", {});
    await expect(installMockPlugin().chat?.startChipDrag(DOWN, { chip: "card" })).resolves.toEqual({
      inserted: false,
    });

    vi.stubGlobal("window", {});
    const seen: unknown[] = [];
    const api = installMockPlugin({
      onChipDrag: (options) => {
        seen.push(options);
        return { inserted: true };
      },
    });
    await expect(api.chat?.startChipDrag(DOWN, { chip: "card", text: "t" })).resolves.toEqual({
      inserted: true,
    });
    expect(seen).toEqual([{ chip: "card", text: "t" }]);
  });

  it("按宿主规则拒绝：没手势、未声明、参数不对", async () => {
    vi.stubGlobal("navigator", { language: "zh-CN" });
    vi.stubGlobal("window", {});
    const noGesture = installMockPlugin({ userActivated: () => false });
    await expect(noGesture.chat?.startChipDrag(DOWN, { chip: "card" })).rejects.toMatchObject({
      code: MOCK_CHAT_ERROR.USER_ACTIVATION_REQUIRED,
    });

    vi.stubGlobal("window", {});
    const declared = installMockPlugin({ chatChips: ["card"] });
    await expect(declared.chat?.startChipDrag(DOWN, { chip: "other" })).rejects.toMatchObject({
      code: MOCK_CHAT_ERROR.CHIP_NOT_DECLARED,
    });
    await expect(declared.chat?.startChipDrag(DOWN, { chip: "" })).rejects.toMatchObject({
      code: MOCK_CHAT_ERROR.INVALID_REQUEST,
    });
  });
});

describe("plugin SDK mock: chat.insertChip", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("校验通过即放入；没手势、未声明、缺 chip 按宿主规则拒绝", async () => {
    vi.stubGlobal("navigator", { language: "zh-CN" });
    vi.stubGlobal("window", {});
    const declared = installMockPlugin({ chatChips: ["card"] });
    await expect(declared.chat?.insertChip({ chip: "card" })).resolves.toEqual({ inserted: true });
    await expect(declared.chat?.insertChip({ chip: "other" })).rejects.toMatchObject({
      code: MOCK_CHAT_ERROR.CHIP_NOT_DECLARED,
    });
    await expect(declared.chat?.insertChip({ chip: "" })).rejects.toMatchObject({
      code: MOCK_CHAT_ERROR.INVALID_REQUEST,
    });

    vi.stubGlobal("window", {});
    const noGesture = installMockPlugin({ userActivated: () => false });
    await expect(noGesture.chat?.insertChip({ chip: "card" })).rejects.toMatchObject({
      code: MOCK_CHAT_ERROR.USER_ACTIVATION_REQUIRED,
    });
  });
});
