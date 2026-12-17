import { beforeEach, describe, expect, it, vi } from "vitest";
import { newFileTab, type EditorTab } from "../../stores/editorTabs";
import type { PluginEditorCandidate } from "./pluginEditorCatalog";
import { rebindRestoredTabs } from "./pluginEditorRestore";

const prefs = vi.hoisted(() => ({ remembered: {} as Record<string, string> }));

vi.mock("./pluginEditorPrefs", () => ({
  rememberedForExt: (ext: string) => prefs.remembered[ext] ?? null,
}));
vi.mock("../open-with/openWithPrefs", () => ({
  readOpenWithPrefs: () => ({ v: 1, categories: {}, exts: {} }),
}));

const DRAWIO = "/ws/a.drawio";
const CANDIDATE = {
  pluginId: "com.example.draw",
  editorId: "drawio",
  extensions: ["drawio"],
} as unknown as PluginEditorCandidate;

function fileTab(path: string): EditorTab {
  return { ...newFileTab(path), loading: false };
}

beforeEach(() => {
  prefs.remembered = {};
});

describe("rebindRestoredTabs (restart strategy a, falling back to b)", () => {
  it("re-opens a skipped file with the remembered plugin when it is still available", () => {
    prefs.remembered = { drawio: "plugin:com.example.draw/drawio" };
    const { tabs, added } = rebindRestoredTabs([], [DRAWIO], [CANDIDATE]);
    expect(added).toEqual([DRAWIO]);
    const tab = tabs[0];
    expect(tab.kind === "file" && tab.pluginEditor?.editorId).toBe("drawio");
    expect(tab.kind === "file" && tab.dirty).toBe(false);
  });

  it("switches a restored built-in tab back to the remembered plugin", () => {
    prefs.remembered = { drawio: "plugin:com.example.draw/drawio" };
    const { tabs } = rebindRestoredTabs([fileTab(DRAWIO)], [], [CANDIDATE]);
    expect(tabs[0].kind === "file" && tabs[0].pluginEditor?.pluginId).toBe("com.example.draw");
  });

  it("keeps the built-in editor (and adds nothing) when no plugin is remembered", () => {
    const restored = [fileTab(DRAWIO)];
    const { tabs, added } = rebindRestoredTabs(restored, ["/ws/b.drawio"], [CANDIDATE]);
    expect(tabs).toBe(restored);
    expect(added).toEqual([]);
  });

  it("falls back to built-in when the remembered plugin is gone", () => {
    prefs.remembered = { drawio: "plugin:com.example.gone/drawio" };
    const restored = [fileTab(DRAWIO)];
    expect(rebindRestoredTabs(restored, [], [CANDIDATE]).tabs).toBe(restored);
  });

  it("never touches built-in supported types", () => {
    prefs.remembered = { md: "plugin:com.example.draw/drawio" };
    const restored = [fileTab("/ws/a.md")];
    const mdCandidate = { ...CANDIDATE, extensions: ["md"] } as unknown as PluginEditorCandidate;
    expect(rebindRestoredTabs(restored, [], [mdCandidate]).tabs).toBe(restored);
  });
});
