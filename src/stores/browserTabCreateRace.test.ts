/**
 * cold→hot 创建窗口内的并发回归（切标签瞬间报 "webview already exists"）。
 *
 * 1. 创建在途时再次 ensureBrowserHot 不得再发一次 BROWSER_TAB_CREATE；
 * 2. 创建在途时的 hide 不得被吞掉：创建完成后子视图应保持隐藏。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { useEditorStore } from "./editorStore";
import type { BrowserTabBounds } from "./browserTabManager";
import {
  resetBrowserOverlaySuspend,
  resumeBrowserViewsForOverlay,
  suspendBrowserViewsForOverlay,
} from "./browserOverlaySuspend";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
  CommandError: { is: () => false },
}));

const BOUNDS: BrowserTabBounds = { x: 0, y: 0, width: 800, height: 600 };

function callsOf(cmd: string): unknown[] {
  return invokeCmdMock.mock.calls.filter(([name]) => name === cmd).map(([, args]) => args);
}

/** 让 BROWSER_TAB_CREATE 挂起，直到测试手动放行。 */
function holdCreate(): () => void {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  invokeCmdMock.mockImplementation((cmd: string) =>
    cmd === CMD.BROWSER_TAB_CREATE ? gate : Promise.resolve(undefined),
  );
  return release;
}

function openTab(url: string): string {
  useEditorStore.getState().openBrowserTab({ url });
  const browsers = useEditorStore.getState().tabs.filter((tab) => tab.kind === "browser");
  return browsers[browsers.length - 1].id;
}

beforeEach(() => {
  resetBrowserOverlaySuspend();
  invokeCmdMock.mockImplementation(() => Promise.resolve(undefined));
  for (const tab of [...useEditorStore.getState().tabs]) {
    useEditorStore.getState().closeTab(tab.id);
  }
  vi.clearAllMocks();
  invokeCmdMock.mockImplementation(() => Promise.resolve(undefined));
  useEditorStore.setState({ tabs: [], activeKey: null });
});

describe("browser tab cold→hot 创建竞态", () => {
  it("创建在途时重复 ensureBrowserHot 只发一次创建", async () => {
    const id = openTab("https://race-a.com");
    const release = holdCreate();

    const first = useEditorStore.getState().ensureBrowserHot(id, BOUNDS);
    const second = useEditorStore.getState().ensureBrowserHot(id, BOUNDS);
    release();
    await Promise.all([first, second]);

    expect(callsOf(CMD.BROWSER_TAB_CREATE)).toHaveLength(1);
    const tab = useEditorStore.getState().tabs.find((t) => t.id === id);
    expect(tab).toEqual(expect.objectContaining({ state: "hot", error: null }));
  });

  it("创建在途时被隐藏，完成后保持隐藏", async () => {
    const id = openTab("https://race-b.com");
    const release = holdCreate();

    const pending = useEditorStore.getState().ensureBrowserHot(id, BOUNDS);
    useEditorStore.getState().hideBrowserTab(id);
    release();
    await pending;

    const visible = callsOf(CMD.BROWSER_TAB_SET_VISIBLE) as Array<{ visible: boolean }>;
    expect(visible.at(-1)).toEqual(expect.objectContaining({ visible: false }));
  });

  it("等待方登记显示后又被隐藏，等待方醒来不再抢显示", async () => {
    const id = openTab("https://race-c.com");
    const release = holdCreate();

    const first = useEditorStore.getState().ensureBrowserHot(id, BOUNDS);
    const second = useEditorStore.getState().ensureBrowserHot(id, BOUNDS);
    useEditorStore.getState().hideBrowserTab(id);
    release();
    await Promise.all([first, second]);

    const visible = callsOf(CMD.BROWSER_TAB_SET_VISIBLE) as Array<{ visible: boolean }>;
    expect(visible.some((call) => call.visible)).toBe(false);
  });
});

describe("浮层挂起期间切换网页 / 文件", () => {
  async function hotHiddenTab(url: string): Promise<string> {
    const id = openTab(url);
    await useEditorStore.getState().ensureBrowserHot(id, BOUNDS);
    useEditorStore.getState().hideBrowserTab(id);
    await vi.waitFor(() =>
      expect(callsOf(CMD.BROWSER_TAB_SET_VISIBLE).at(-1)).toEqual(
        expect.objectContaining({ visible: false }),
      ),
    );
    vi.clearAllMocks();
    return id;
  }

  it("停在文件时浮层打开，期间切回网页，浮层关闭后网页要显示", async () => {
    const id = await hotHiddenTab("https://overlay-a.com");

    suspendBrowserViewsForOverlay();
    await useEditorStore.getState().ensureBrowserHot(id, BOUNDS);
    expect(callsOf(CMD.BROWSER_TAB_SET_VISIBLE)).toHaveLength(0);

    resumeBrowserViewsForOverlay();
    await vi.waitFor(() =>
      expect(callsOf(CMD.BROWSER_TAB_SET_VISIBLE).at(-1)).toEqual(
        expect.objectContaining({ visible: true }),
      ),
    );
  });

  it("网页可见时浮层打开，期间切到文件，浮层关闭后网页不得重显", async () => {
    const id = openTab("https://overlay-b.com");
    await useEditorStore.getState().ensureBrowserHot(id, BOUNDS);

    suspendBrowserViewsForOverlay();
    useEditorStore.getState().hideBrowserTab(id);
    await Promise.resolve();
    vi.clearAllMocks();

    resumeBrowserViewsForOverlay();
    await Promise.resolve();
    const visible = callsOf(CMD.BROWSER_TAB_SET_VISIBLE) as Array<{ visible: boolean }>;
    expect(visible.some((call) => call.visible)).toBe(false);
  });
});
