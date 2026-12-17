import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PREF_KEY_PLUGIN_EDITOR_CHOICES } from "../plugin-editors/pluginEditorConstants";
import { usePluginEditorPromptStore } from "../plugin-editors/pluginEditorPromptStore";

const DRAW = { pluginId: "com.example.draw", editorId: "drawio", extensions: ["drawio", "tif"] };

const invokeCmd = vi.hoisted(() => vi.fn());
const openChatFile = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const openPluginEditor = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../chat-peek/openFromChat", () => ({ openChatFile }));
vi.mock("../chat-workspace/chatPaneVisibility", () => ({
  readChatPaneVisibility: () => ({ editor: true }),
}));
vi.mock("../plugin-editors/pluginEditorStore", () => ({
  readPluginEditorCandidates: () => [DRAW],
}));
vi.mock("../plugin-editors/openPluginEditor", () => ({ openPluginEditor }));

import { openWith, openWithDefault } from "./openWith";

function remember(exts: Record<string, string>) {
  useUiPreferences.setState({
    values: { [PREF_KEY_PLUGIN_EDITOR_CHOICES]: JSON.stringify({ v: 1, exts }) },
  });
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invokeCmd.mockReset().mockResolvedValue(undefined);
  openChatFile.mockClear();
  openPluginEditor.mockClear();
  useUiPreferences.setState({ values: {} });
  usePluginEditorPromptStore.setState({ prompt: null });
});

describe("openWith plugin editors", () => {
  it("leaves built-in extensions to the built-in editor", async () => {
    remember({ md: "plugin:com.example.draw/drawio" });
    expect(await openWith({ path: "D:/a.md", source: "chatPath" })).toEqual({ kind: "app" });
    expect(openPluginEditor).not.toHaveBeenCalled();
    expect(usePluginEditorPromptStore.getState().prompt).toBeNull();
  });

  it("prompts for unsupported extensions and the prompt can open the default way", async () => {
    const action = await openWith({ path: "D:/a.drawio", source: "fileTree" });
    expect(action).toEqual({ kind: "pluginPrompt" });
    const prompt = usePluginEditorPromptStore.getState().prompt;
    expect(prompt?.request.path).toBe("D:/a.drawio");
    expect(openChatFile).not.toHaveBeenCalled();
    await prompt?.openDefault();
    expect(openChatFile).toHaveBeenCalledWith("D:/a.drawio", expect.anything());
    expect(openPluginEditor).not.toHaveBeenCalled();
  });

  it("opens the remembered plugin directly", async () => {
    remember({ drawio: "plugin:com.example.draw/drawio" });
    await openWith({ path: "D:/a.drawio", source: "chatPath" });
    expect(openPluginEditor).toHaveBeenCalledWith("D:/a.drawio", "com.example.draw", "drawio");
    expect(usePluginEditorPromptStore.getState().prompt).toBeNull();
  });

  it("openWithDefault ignores plugin candidates", async () => {
    expect(await openWithDefault({ path: "D:/a.drawio", source: "chatPath" })).toEqual({
      kind: "app",
    });
  });
});
