// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PERSIST_KEY } from "../platform/storage";
import {
  CHAT_COLUMN_CUSTOM_MAX_PX,
  CHAT_COLUMN_CUSTOM_MIN_PX,
  DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX,
} from "../shared/theme/chatLayout";

// 每条用例 resetModules 后重新 import 整棵依赖树；冷缓存下首次转译在全量并发时会撑爆 5s 用例超时。
// 收集阶段预热一次，用例里只剩转译缓存命中。超时值不变（同 c880db4b2）。
await import("./themeStore");
await import("./chatColumnWidthActions");

/** 重新加载 store 与动作模块：动作绑定的必须是同一次加载出来的 store。 */
async function load() {
  vi.resetModules();
  const store = (await import("./themeStore")).useThemeStore;
  const actions = await import("./chatColumnWidthActions");
  return { store, ...actions };
}

function persisted(): Record<string, unknown> {
  const raw = localStorage.getItem(PERSIST_KEY.THEME_STORAGE);
  return raw ? (JSON.parse(raw) as { state: Record<string, unknown> }).state : {};
}

function seed(state: Record<string, unknown>) {
  localStorage.setItem(PERSIST_KEY.THEME_STORAGE, JSON.stringify({ state, version: 0 }));
}

describe("自定义对话区宽度（theme-storage）", () => {
  beforeEach(() => localStorage.clear());

  it("默认：模式自动，自定义像素为默认值", async () => {
    const state = (await load()).store.getState();
    expect(state.chatColumnWidth).toBe("auto");
    expect(state.chatColumnCustomWidthPx).toBe(DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX);
  });

  it("设成自定义：模式切到 custom，像素夹取后写进 theme-storage，重新加载读回", async () => {
    const first = await load();
    first.setChatColumnCustomWidth(1234);
    expect(persisted().chatColumnWidth).toBe("custom");
    expect(persisted().chatColumnCustomWidthPx).toBe(1234);
    const second = await load();
    expect(second.store.getState().chatColumnWidth).toBe("custom");
    expect(second.store.getState().chatColumnCustomWidthPx).toBe(1234);
    second.setChatColumnCustomWidth(1);
    expect(second.store.getState().chatColumnCustomWidthPx).toBe(CHAT_COLUMN_CUSTOM_MIN_PX);
  });

  it("恢复默认：回到自动、像素回默认", async () => {
    const { store, setChatColumnCustomWidth, resetChatColumnWidth } = await load();
    setChatColumnCustomWidth(1500);
    resetChatColumnWidth();
    expect(store.getState().chatColumnWidth).toBe("auto");
    expect(store.getState().chatColumnCustomWidthPx).toBe(DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX);
    expect(persisted().chatColumnCustomWidthPx).toBe(DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX);
  });

  it("持久化里的非法像素回默认、越界夹取，其它设置不受影响", async () => {
    seed({ mode: "dark", chatColumnWidth: "custom", chatColumnCustomWidthPx: "wide" });
    let { store } = await load();
    expect(store.getState().chatColumnWidth).toBe("custom");
    expect(store.getState().chatColumnCustomWidthPx).toBe(DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX);
    expect(store.getState().mode).toBe("dark");
    seed({ chatColumnWidth: "custom", chatColumnCustomWidthPx: 99999 });
    ({ store } = await load());
    expect(store.getState().chatColumnCustomWidthPx).toBe(CHAT_COLUMN_CUSTOM_MAX_PX);
  });

  it("只选档位（不拖）不改自定义像素", async () => {
    const { store, setChatColumnCustomWidth } = await load();
    setChatColumnCustomWidth(1000);
    store.getState().setChatColumnWidth("wide");
    expect(store.getState().chatColumnWidth).toBe("wide");
    expect(store.getState().chatColumnCustomWidthPx).toBe(1000);
  });
});
