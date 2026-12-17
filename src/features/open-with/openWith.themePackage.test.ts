import { beforeEach, describe, expect, it, vi } from "vitest";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { useThemeImportStore } from "../theme/store/themeImportStore";
import { PREF_KEY_OPEN_WITH } from "./openWithConstants";
import { canOpenInApp } from "./openChoices";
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

const PACKAGE = "D:/out/Night Owl.sdt";

function queue() {
  return useThemeImportStore.getState().queue;
}

beforeEach(() => {
  invokeCmd.mockReset().mockResolvedValue(undefined);
  openChatFile.mockClear();
  useUiPreferences.setState({ values: {} });
  useThemeImportStore.setState({ queue: [] });
});

describe("openWith · theme packages", () => {
  it("queues theme import review for chat links, tool cards and search results", async () => {
    for (const source of ["chatPath", "toolCard", "searchResult"] as const) {
      await expect(openWith({ path: PACKAGE, source })).resolves.toEqual({
        kind: "themeImport",
      });
    }
    expect(queue()).toEqual([PACKAGE]);
    expect(openChatFile).not.toHaveBeenCalled();
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("keeps Ctrl-click and a saved in-app preference out of the editor", async () => {
    useUiPreferences.setState({
      values: {
        [PREF_KEY_OPEN_WITH]: serializeOpenWithPrefs({ ...emptyPrefs(), exts: { sdt: "app" } }),
      },
    });
    await openWith({ path: PACKAGE, source: "chatPath", direct: true });
    await openWith({ path: PACKAGE, source: "git" });
    expect(queue()).toEqual([PACKAGE]);
    expect(openChatFile).not.toHaveBeenCalled();
  });

  it("runs the themeImport action through the import queue", async () => {
    await runOpenAction(PACKAGE, { kind: "themeImport" });
    expect(queue()).toEqual([PACKAGE]);
  });

  it("never counts a theme package as openable in the app", () => {
    expect(canOpenInApp(PACKAGE)).toBe(false);
    expect(canOpenInApp("D:/a.sdt/readme.md")).toBe(true);
  });
});
