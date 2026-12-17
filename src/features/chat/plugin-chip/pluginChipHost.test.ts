import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeCmd } = vi.hoisted(() => ({
  invokeCmd: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
}));
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: (command: string, args?: unknown) => invokeCmd(command, args),
}));
vi.mock("../../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope-token",
}));
vi.mock("../../../i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../i18n")>()),
  getLocale: () => "zh-CN",
}));

import { PLUGIN_WORKSPACE_ERROR } from "../../../generated/pluginWorkspaceProtocol";
import { CMD } from "../../../platform/commands";
import { PLUGIN_CHIP_LABEL_MAX_CHARS } from "./constants";
import { listPluginChatChips, resolvePluginChip } from "./pluginChipHost";

const PLUGIN = "dev.example.plugin";

beforeEach(() => {
  invokeCmd.mockReset();
  invokeCmd.mockResolvedValue({});
});

describe("resolvePluginChip", () => {
  it("没有覆盖内容时 overrides 传 null，带上语言与账号作用域", async () => {
    await resolvePluginChip({ pluginId: PLUGIN, chipId: "report" }, "thread-1");
    expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_CHAT_CHIP_RESOLVE, {
      pluginId: PLUGIN,
      chipId: "report",
      threadId: "thread-1",
      overrides: null,
      locale: "zh-CN",
      scopeToken: "scope-token",
    });
  });

  it("覆盖内容按对象原样传", async () => {
    const overrides = { label: "第 47 周", ref: "week-47", files: ["payload/a.png"] };
    await resolvePluginChip({ pluginId: PLUGIN, chipId: "report", overrides }, "");
    expect(invokeCmd).toHaveBeenCalledWith(
      CMD.PLUGIN_CHAT_CHIP_RESOLVE,
      expect.objectContaining({ threadId: "", overrides }),
    );
  });

  it("覆盖内容超限：前端先拒绝（生成的 TOO_LARGE 码），不调宿主", async () => {
    const label = "x".repeat(PLUGIN_CHIP_LABEL_MAX_CHARS + 1);
    await expect(
      resolvePluginChip({ pluginId: PLUGIN, chipId: "report", overrides: { label } }, "t"),
    ).rejects.toMatchObject({ code: PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_TOO_LARGE });
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});

describe("listPluginChatChips", () => {
  it("按当前语言调 plugin_chat_chip_list", async () => {
    invokeCmd.mockResolvedValue([]);
    await expect(listPluginChatChips()).resolves.toEqual([]);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_CHAT_CHIP_LIST, { locale: "zh-CN" });
  });
});
