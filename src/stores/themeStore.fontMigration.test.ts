// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PERSIST_KEY } from "../platform/storage";
import { FONT_DEFAULT_REVISION, FONT_DEFAULT_REVISION_KEY } from "./themeFonts";

async function loadStore() {
  vi.resetModules();
  return (await import("./themeStore")).useThemeStore;
}

function persisted(): Record<string, unknown> {
  const raw = localStorage.getItem(PERSIST_KEY.THEME_STORAGE);
  return raw ? (JSON.parse(raw) as { state: Record<string, unknown> }).state : {};
}

function seed(state: Record<string, unknown>) {
  localStorage.setItem(PERSIST_KEY.THEME_STORAGE, JSON.stringify({ state, version: 0 }));
}

function stubPlatform(platform: string) {
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
}

describe("theme-storage 里的默认字体迁移", () => {
  beforeEach(() => {
    localStorage.clear();
    stubPlatform("Win32");
  });
  afterEach(() => vi.restoreAllMocks());

  it("新用户（没有存储）默认鸿蒙，对话字体跟随界面字体", async () => {
    const state = (await loadStore()).getState();
    expect(state.fontFamily).toBe("harmony");
    expect(state.chatFontFamily).toBe("default");
  });

  it("Windows 老用户存的旧默认 noto 迁到鸿蒙，并写上迁移标记", async () => {
    seed({ fontFamily: "noto", mode: "dark" });
    const store = await loadStore();
    expect(store.getState().fontFamily).toBe("harmony");
    expect(store.getState().mode).toBe("dark");
    store.getState().setMode("light");
    expect(persisted().fontFamily).toBe("harmony");
    expect(persisted()[FONT_DEFAULT_REVISION_KEY]).toBe(FONT_DEFAULT_REVISION);
  });

  it("mac 老用户存的旧默认 pingfang 同样迁到鸿蒙", async () => {
    stubPlatform("MacIntel");
    seed({ fontFamily: "pingfang" });
    expect((await loadStore()).getState().fontFamily).toBe("harmony");
  });

  it("迁移只生效一次：迁移后手动选回 noto，重启后保持 noto", async () => {
    seed({ fontFamily: "noto" });
    let store = await loadStore();
    expect(store.getState().fontFamily).toBe("harmony");
    store.getState().setFontFamily("noto");
    expect(persisted().fontFamily).toBe("noto");
    store = await loadStore();
    expect(store.getState().fontFamily).toBe("noto");
  });

  it("老用户自己选过的其他字体、系统字体、对话字体都不被覆盖", async () => {
    seed({ fontFamily: "system", chatFontFamily: "serif" });
    let state = (await loadStore()).getState();
    expect(state.fontFamily).toBe("system");
    expect(state.chatFontFamily).toBe("serif");
    seed({ fontFamily: "yahei", chatFontFamily: "mono" });
    state = (await loadStore()).getState();
    expect(state.fontFamily).toBe("yahei");
    expect(state.chatFontFamily).toBe("mono");
  });
});
