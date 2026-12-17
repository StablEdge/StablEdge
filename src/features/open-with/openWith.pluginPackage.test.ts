import { beforeEach, describe, expect, it, vi } from "vitest";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { usePluginFileOpenStore } from "../plugin-file-open/pluginFileOpenStore";
import { PREF_KEY_OPEN_WITH } from "./openWithConstants";
import { emptyPrefs, serializeOpenWithPrefs } from "./openWithPrefs";

const invokeCmd = vi.hoisted(() => vi.fn());
const openChatFile = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../chat-peek/openFromChat", () => ({ openChatFile }));
vi.mock("../chat-workspace/chatPaneVisibility", () => ({
  readChatPaneVisibility: () => ({ editor: true }),
}));

import { openWith, runOpenAction } from "./openWith";

const PACKAGE = "D:/out/writer-studio.seplugin";

function queue() {
  return usePluginFileOpenStore.getState().queue;
}

beforeEach(() => {
  invokeCmd.mockReset().mockResolvedValue(undefined);
  openChatFile.mockClear();
  useUiPreferences.setState({ values: {} });
  usePluginFileOpenStore.setState({ queue: [] });
});

describe("openWith · plugin packages", () => {
  it("queues install review for chat links, tool cards and search results", async () => {
    for (const source of ["chatPath", "toolCard", "searchResult"] as const) {
      await expect(openWith({ path: PACKAGE, source })).resolves.toEqual({
        kind: "pluginInstall",
      });
    }
    expect(queue()).toEqual([PACKAGE]);
    expect(openChatFile).not.toHaveBeenCalled();
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("keeps Ctrl-click and a saved in-app preference out of the editor", async () => {
    useUiPreferences.setState({
      values: {
        [PREF_KEY_OPEN_WITH]: serializeOpenWithPrefs({
          ...emptyPrefs(),
          exts: { seplugin: "app" },
        }),
      },
    });
    await openWith({ path: PACKAGE, source: "chatPath", direct: true });
    await openWith({ path: PACKAGE, source: "git" });
    expect(queue()).toEqual([PACKAGE]);
    expect(openChatFile).not.toHaveBeenCalled();
  });

  it("runs the pluginInstall action through the install queue", async () => {
    await runOpenAction(PACKAGE, { kind: "pluginInstall" });
    expect(queue()).toEqual([PACKAGE]);
  });
});
