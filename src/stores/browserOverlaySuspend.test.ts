/**
 * 浮层挂起/恢复浏览器子视图回归（公告面板被原生子 WebView 遮挡修复）。
 *
 * 背景：内嵌浏览器是原生子 WebView，永远绘制在主 WebView 之上，DOM 浮层的
 * z-index 无法盖过它。浮层打开期间必须把"当前可见"的浏览器子视图临时隐藏。
 *
 * 本测试锁三条不变量：
 * 1. 挂起隐藏可见标签、恢复只重显挂起前可见的标签；
 * 2. 本就隐藏的 hot 标签不会在恢复时被误显示；
 * 3. 引用计数：嵌套浮层只在最后一个关闭时恢复。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { useEditorStore } from "./editorStore";
import {
  getBrowserOverlaySuspendedSnapshot,
  suspendBrowserViewsForOverlay,
  resumeBrowserViewsForOverlay,
} from "./browserOverlaySuspend";
import { isCollapsedBrowserBounds, type BrowserTabBounds } from "./browserTabManager";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
  CommandError: { is: () => false },
}));

const BOUNDS: BrowserTabBounds = { x: 0, y: 0, width: 800, height: 600 };

/** 新建并转 hot（创建即可见）。url 会被 store 归一化，按最后一个浏览器标签取 id。 */
async function openHotTab(url: string): Promise<string> {
  useEditorStore.getState().openBrowserTab({ url });
  const browsers = useEditorStore.getState().tabs.filter((x) => x.kind === "browser");
  const id = browsers[browsers.length - 1].id;
  await useEditorStore.getState().ensureBrowserHot(id, BOUNDS);
  return id;
}

/** 过滤 BROWSER_TAB_SET_VISIBLE 调用，返回 [tabId 入参, visible] 序列。 */
function setVisibleCalls(): Array<{ tabId: string; visible: boolean }> {
  return invokeCmdMock.mock.calls
    .filter(([cmd]) => cmd === CMD.BROWSER_TAB_SET_VISIBLE)
    .map(([, args]) => args as { tabId: string; visible: boolean });
}

beforeEach(() => {
  // 先把上一轮的标签全部关闭，收敛 browserTabManager 的模块级可见性记账。
  invokeCmdMock.mockImplementation(() => Promise.resolve(undefined));
  for (const tab of [...useEditorStore.getState().tabs]) {
    useEditorStore.getState().closeTab(tab.id);
  }
  vi.clearAllMocks();
  invokeCmdMock.mockImplementation(() => Promise.resolve(undefined));
  useEditorStore.setState({
    tabs: [],
    activeKey: null,
    errorsByPath: {},
    warningsByPath: {},
    revealRequest: null,
  });
});

describe("browserOverlaySuspend", () => {
  it("把 CSS hidden 产生的零面积识别为不可显示", () => {
    expect(isCollapsedBrowserBounds({ x: 10, y: 10, width: 0, height: 600 })).toBe(true);
    expect(isCollapsedBrowserBounds({ x: 10, y: 10, width: 800, height: 0 })).toBe(true);
    expect(isCollapsedBrowserBounds(BOUNDS)).toBe(false);
  });

  it("挂起隐藏可见标签，恢复重显同一批标签", async () => {
    await openHotTab("https://a.com");
    vi.clearAllMocks();

    suspendBrowserViewsForOverlay();
    expect(setVisibleCalls()).toEqual([expect.objectContaining({ visible: false })]);

    resumeBrowserViewsForOverlay();
    // 同一标签的显隐按序排队，等 hide 完成后才发 show。
    await vi.waitFor(() => expect(setVisibleCalls()).toHaveLength(2));
    expect(setVisibleCalls()[1]).toEqual(expect.objectContaining({ visible: true }));
  });

  it("本就隐藏的 hot 标签不会在恢复时被误显示", async () => {
    const id = await openHotTab("https://a.com");
    // 模拟编辑器收起 / 切走标签：BrowserTabBody 卸载时 hideBrowserTab。
    useEditorStore.getState().hideBrowserTab(id);
    await Promise.resolve();
    vi.clearAllMocks();

    suspendBrowserViewsForOverlay();
    resumeBrowserViewsForOverlay();
    await Promise.resolve();
    // 挂起前不可见 → 整个挂起/恢复周期不应有任何显隐调用。
    expect(setVisibleCalls()).toHaveLength(0);
  });

  it("嵌套浮层引用计数：最后一个关闭才恢复", async () => {
    await openHotTab("https://a.com");
    vi.clearAllMocks();

    suspendBrowserViewsForOverlay();
    suspendBrowserViewsForOverlay();
    // 第二个浮层不重复隐藏。
    expect(setVisibleCalls()).toHaveLength(1);

    resumeBrowserViewsForOverlay();
    await Promise.resolve();
    expect(setVisibleCalls()).toHaveLength(1);

    resumeBrowserViewsForOverlay();
    await vi.waitFor(() => expect(setVisibleCalls()).toHaveLength(2));
    expect(setVisibleCalls()[1]).toEqual(expect.objectContaining({ visible: true }));
  });

  it("恢复原生视图完成前保持快照占位", async () => {
    await openHotTab("https://a.com");
    let resolveShow: (() => void) | undefined;
    const showDone = new Promise<void>((resolve) => {
      resolveShow = resolve;
    });
    invokeCmdMock.mockImplementation((cmd, args) => {
      if (
        cmd === CMD.BROWSER_TAB_SET_VISIBLE &&
        (args as { visible?: boolean } | undefined)?.visible
      ) {
        return showDone;
      }
      return Promise.resolve(undefined);
    });

    suspendBrowserViewsForOverlay();
    expect(getBrowserOverlaySuspendedSnapshot()).toBe(true);
    resumeBrowserViewsForOverlay();
    expect(getBrowserOverlaySuspendedSnapshot()).toBe(true);

    resolveShow?.();
    await vi.waitFor(() => expect(getBrowserOverlaySuspendedSnapshot()).toBe(false));
  });

  it("挂起期间 ensureBrowserHot 不会把 hot 标签重新显示", async () => {
    const id = await openHotTab("https://a.com");
    vi.clearAllMocks();

    suspendBrowserViewsForOverlay();
    await useEditorStore.getState().ensureBrowserHot(id, BOUNDS);

    expect(setVisibleCalls()).toEqual([expect.objectContaining({ visible: false })]);

    resumeBrowserViewsForOverlay();
    await Promise.resolve();
    expect(setVisibleCalls()).toHaveLength(2);
    expect(setVisibleCalls()[1]).toEqual(expect.objectContaining({ visible: true }));
  });

  it("挂起期间被关闭的标签不会在恢复时重显", async () => {
    const id = await openHotTab("https://a.com");
    vi.clearAllMocks();

    suspendBrowserViewsForOverlay();
    useEditorStore.getState().closeTab(id);
    vi.clearAllMocks();

    resumeBrowserViewsForOverlay();
    await Promise.resolve();
    expect(setVisibleCalls()).toHaveLength(0);
  });
});
