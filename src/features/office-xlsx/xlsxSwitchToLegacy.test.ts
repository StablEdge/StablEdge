import { afterEach, describe, expect, it, vi } from "vitest";

import { clearXlsxLegacyTab, xlsxLegacyTabState } from "./xlsxLegacyTabs";
import { switchXlsxTabToLegacy } from "./xlsxSwitchToLegacy";

type FakeTab = { kind: "file"; path: string; dataUrl: string | null };
type FakeState = { tabs: FakeTab[]; reloadFromDisk: (path: string) => Promise<void> };

const store = vi.hoisted(() => {
  const listeners = new Set<(state: FakeState) => void>();
  const api = {
    state: { tabs: [], reloadFromDisk: async () => undefined } as FakeState,
    getState: () => api.state,
    subscribe: (listener: (state: FakeState) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setTabs(tabs: FakeTab[]) {
      api.state = { ...api.state, tabs };
      for (const listener of listeners) listener(api.state);
    },
  };
  return api;
});

vi.mock("../../stores/editorStore", () => ({ useEditorStore: store }));
vi.mock("../../platform/log", () => ({ logger: { error: vi.fn() } }));

const PATH = "C:/w/book.xlsx";

afterEach(() => {
  clearXlsxLegacyTab(PATH);
  store.state = { tabs: [], reloadFromDisk: async () => undefined };
});

describe("switchXlsxTabToLegacy", () => {
  it("按路径打开的标签（没有 data URL）：先记 loading、强制重读，读完记 ready", async () => {
    let finishReload: () => void = () => undefined;
    const reloadFromDisk = vi.fn(
      () => new Promise<void>((resolve) => (finishReload = () => resolve())),
    );
    store.state = { tabs: [{ kind: "file", path: PATH, dataUrl: null }], reloadFromDisk };

    const switching = switchXlsxTabToLegacy(PATH);
    expect(xlsxLegacyTabState(PATH)).toBe("loading");
    expect(reloadFromDisk).toHaveBeenCalledWith(PATH);
    finishReload();
    await switching;
    expect(xlsxLegacyTabState(PATH)).toBe("ready");
  });

  it("标签已有 data URL（开关关着）：直接 ready，不重读", async () => {
    const reloadFromDisk = vi.fn(async () => undefined);
    store.state = { tabs: [{ kind: "file", path: PATH, dataUrl: "data:x" }], reloadFromDisk };
    await switchXlsxTabToLegacy(PATH);
    expect(xlsxLegacyTabState(PATH)).toBe("ready");
    expect(reloadFromDisk).not.toHaveBeenCalled();
  });

  it("关掉标签后清掉记录，重读失败也不会卡在 loading", async () => {
    store.state = {
      tabs: [{ kind: "file", path: PATH, dataUrl: null }],
      reloadFromDisk: async () => {
        throw new Error("disk gone");
      },
    };
    await switchXlsxTabToLegacy(PATH);
    expect(xlsxLegacyTabState(PATH)).toBe("ready");

    store.setTabs([]);
    expect(xlsxLegacyTabState(PATH)).toBeNull();
  });
});
