/**
 * ISSUE-0053「一直转圈」：浏览器标签的 loading 必须有终态。
 *
 * 1. 后退 / 前进命令返回即收尾（同文档历史、冷重建后的空历史都不会回传导航事件）；
 * 2. 宿主创建迟迟不返回时，超时兜底把 loading 落回 false；
 * 3. cold 标签的后退不再把 loading 挂起（没有 WebView 能响应它）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { useEditorStore } from "./editorStore";
import type { BrowserTabBounds } from "./browserTabManager";
import { BROWSER_LOADING_TIMEOUT_MS } from "./browserLoadingWatchdog";
import { resetBrowserOverlaySuspend } from "./browserOverlaySuspend";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
  CommandError: { is: () => false },
}));

const BOUNDS: BrowserTabBounds = { x: 0, y: 0, width: 800, height: 600 };

function openTab(url: string): string {
  useEditorStore.getState().openBrowserTab({ url });
  const browsers = useEditorStore.getState().tabs.filter((tab) => tab.kind === "browser");
  return browsers[browsers.length - 1].id;
}

function loadingOf(id: string): boolean | undefined {
  const tab = useEditorStore.getState().tabs.find((t) => t.id === id);
  return tab && tab.kind === "browser" ? tab.loading : undefined;
}

beforeEach(() => {
  resetBrowserOverlaySuspend();
  vi.clearAllMocks();
  invokeCmdMock.mockImplementation(() => Promise.resolve(undefined));
  useEditorStore.setState({ tabs: [], activeKey: null });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("browser tab loading 终态", () => {
  it("后退命令返回后即使没有导航回显也停止转圈", async () => {
    const id = openTab("https://loading-a.com");
    await useEditorStore.getState().ensureBrowserHot(id, BOUNDS);
    useEditorStore.getState().navigateBrowserTab(id, "https://loading-a.com/#second");
    await vi.waitFor(() => expect(loadingOf(id)).toBe(false));

    useEditorStore.getState().browserGoBack(id);
    expect(loadingOf(id)).toBe(true);
    await vi.waitFor(() => expect(loadingOf(id)).toBe(false));
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.BROWSER_TAB_GO_BACK, expect.anything());
  });

  it("创建卡住时超时兜底把 loading 落回 false", async () => {
    vi.useFakeTimers();
    invokeCmdMock.mockImplementation((cmd: string) =>
      cmd === CMD.BROWSER_TAB_CREATE ? new Promise(() => {}) : Promise.resolve(undefined),
    );
    const id = openTab("https://loading-b.com");
    void useEditorStore.getState().ensureBrowserHot(id, BOUNDS);
    expect(loadingOf(id)).toBe(true);

    vi.advanceTimersByTime(BROWSER_LOADING_TIMEOUT_MS - 1);
    expect(loadingOf(id)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(loadingOf(id)).toBe(false);
  });

  it("cold 标签后退不挂起 loading", () => {
    const id = openTab("https://loading-c.com");
    useEditorStore.getState().navigateBrowserTab(id, "https://loading-c.com/next");
    useEditorStore.setState((s) => ({
      tabs: s.tabs.map((t) => (t.id === id && t.kind === "browser" ? { ...t, loading: false } : t)),
    }));

    useEditorStore.getState().browserGoBack(id);
    expect(loadingOf(id)).toBe(false);
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.BROWSER_TAB_GO_BACK, expect.anything());
  });
});
