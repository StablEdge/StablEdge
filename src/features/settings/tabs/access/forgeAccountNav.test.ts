import { beforeEach, describe, expect, it, vi } from "vitest";

const emitUiEventMock = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => {}));
vi.mock("../../../../platform/emit", () => ({ emitUiEvent: emitUiEventMock }));

import { EVENT } from "../../../../platform/events";
import { resolveSettingsPage } from "../../navigation";
import { FORGE_ACCOUNTS_SETTINGS_TAB, openForgeAccountsSettings } from "./forgeAccountNav";

describe("forgeAccountNav", () => {
  beforeEach(() => emitUiEventMock.mockClear());

  it("「去代码托管账号」落到 连接与账号 › 代码托管账号", () => {
    expect(FORGE_ACCOUNTS_SETTINGS_TAB).toBe("connect.forge");
    expect(resolveSettingsPage(FORGE_ACCOUNTS_SETTINGS_TAB, "general.chat", false)).toBe(
      "connect.forge",
    );
    // 个人版裁剪团队页时也不受影响：代码托管账号不是团队页。
    expect(resolveSettingsPage(FORGE_ACCOUNTS_SETTINGS_TAB, undefined, true)).toBe("connect.forge");
  });

  it("openForgeAccountsSettings 用新页 id 发打开设置事件", () => {
    openForgeAccountsSettings();
    expect(emitUiEventMock).toHaveBeenCalledWith(EVENT.UI.OPEN_SETTINGS, {
      tab: "connect.forge",
    });
  });
});
