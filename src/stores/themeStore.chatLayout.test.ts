// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PERSIST_KEY } from "../platform/storage";
import { DEFAULT_CHAT_COLUMN_WIDTH, resolveChatColumnWidth } from "../shared/theme/chatLayout";

// 每条用例 resetModules 后重新 import 整棵依赖树；冷缓存下首次转译在全量并发时会撑爆 5s 用例超时。
// 收集阶段预热一次，用例里只剩转译缓存命中。超时值不变（同 c880db4b2）。
await import("./themeStore");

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

describe("对话区排版设置", () => {
  beforeEach(() => localStorage.clear());

  it("默认：宽度自动、字体跟随", async () => {
    const store = await loadStore();
    expect(DEFAULT_CHAT_COLUMN_WIDTH).toBe("auto");
    const state = store.getState();
    expect(state.chatColumnWidth).toBe("auto");
    expect(state.chatFontFamily).toBe("default");
  });

  it("旧「宽屏放大」迁移：auto → 自动，off → 标准", async () => {
    seed({ chatWideScale: "auto" });
    expect((await loadStore()).getState().chatColumnWidth).toBe("auto");
    seed({ chatWideScale: "off" });
    expect((await loadStore()).getState().chatColumnWidth).toBe("standard");
  });

  it("未知值、缺字段回落自动，其他设置不受影响", async () => {
    seed({ mode: "dark", chatWideScale: "huge", chatColumnWidth: "giant" });
    const store = await loadStore();
    expect(store.getState().chatColumnWidth).toBe("auto");
    expect(store.getState().mode).toBe("dark");
    expect(resolveChatColumnWidth(undefined)).toBe("auto");
  });

  it("新字段优先于旧开关；写回时不再带旧字段", async () => {
    seed({ chatWideScale: "off", chatColumnWidth: "fill" });
    const store = await loadStore();
    expect(store.getState().chatColumnWidth).toBe("fill");
    store.getState().setChatColumnWidth("wide");
    expect(persisted().chatColumnWidth).toBe("wide");
    expect(persisted()).not.toHaveProperty("chatWideScale");
  });

  it("五选项时代的旧值：最宽 → 宽，较宽（wide）仍是宽", async () => {
    seed({ chatColumnWidth: "widest" });
    let store = await loadStore();
    expect(store.getState().chatColumnWidth).toBe("wide");
    store.getState().setChatFontFamily("serif");
    expect(persisted().chatColumnWidth).toBe("wide");
    seed({ chatColumnWidth: "wide" });
    store = await loadStore();
    expect(store.getState().chatColumnWidth).toBe("wide");
    // 新字段的旧值优先于更早的旧开关。
    seed({ chatWideScale: "off", chatColumnWidth: "widest" });
    expect((await loadStore()).getState().chatColumnWidth).toBe("wide");
    expect(resolveChatColumnWidth("widest")).toBe("wide");
    expect(resolveChatColumnWidth("wide")).toBe("wide");
    expect(resolveChatColumnWidth("fill")).toBe("fill");
    expect(resolveChatColumnWidth("constructor")).toBe("auto");
  });

  it("两项改动写进 theme-storage，重新加载读回", async () => {
    let store = await loadStore();
    store.getState().setChatColumnWidth("standard");
    store.getState().setChatFontFamily("mono");
    store = await loadStore();
    const state = store.getState();
    expect(state.chatColumnWidth).toBe("standard");
    expect(state.chatFontFamily).toBe("mono");
  });

  it("非法的字体回落默认", async () => {
    seed({ chatFontFamily: "comic" });
    expect((await loadStore()).getState().chatFontFamily).toBe("default");
  });

  it("早期的对话字号、输入框行数字段直接忽略，写回时丢弃，全局字号不受影响", async () => {
    seed({ fontSize: "lg", chatFontSize: "xl", composerMinLines: 4 });
    const store = await loadStore();
    const state = store.getState() as unknown as Record<string, unknown>;
    expect(state.fontSize).toBe("lg");
    expect(state).not.toHaveProperty("chatFontSize");
    expect(state).not.toHaveProperty("composerMinLines");
    store.getState().setChatFontFamily("sans");
    expect(persisted()).not.toHaveProperty("chatFontSize");
    expect(persisted()).not.toHaveProperty("composerMinLines");
  });
});
