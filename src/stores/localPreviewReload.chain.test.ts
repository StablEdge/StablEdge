/**
 * 浏览器标签预览沿引用链刷新（Q186-A2）：链上的 html / css / js 改了防抖后重载；
 * 贴图、跳转链接、同目录下没引用的文件都不触发。原有判定见 localPreviewReload.test.ts。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { BROWSER_TAB_STATE } from "../components/editor/constants";
import { PREVIEW_CHAIN_RELOAD_DEBOUNCE_MS } from "../features/editor/disk-sync/constants";
import { absolutePathToFileUrl, newBrowserTab } from "./editorTabs";

const invokeCmdMock = vi.hoisted(() => vi.fn());
const reloadBrowserTab = vi.hoisted(() => vi.fn());
const editorState = vi.hoisted(() => ({ tabs: [] as unknown[], reloadBrowserTab }));

vi.mock("../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));
vi.mock("./editorStore", () => ({ useEditorStore: { getState: () => editorState } }));

import {
  hasCachedWatchSetsForTest,
  localPreviewChainList,
  reloadChangedLocalPreviews,
  resetLocalPreviewReloadForTest,
} from "./localPreviewReload";

const DIR = "D:\\ws\\site";
const PAGE = `${DIR}\\index.html`;
const TEXTS: Record<string, string> = {
  [PAGE]:
    '<html><head><script type="module" src="js/main.js"></script></head>' +
    '<body><a href="about.html">关于</a></body></html>',
  [`${DIR}\\js\\main.js`]: 'import { scene } from "./scene.js";\nimport "../css-loader.js";',
  [`${DIR}\\js\\scene.js`]:
    'const tex = new URL("../textures/wood.png", import.meta.url);\n' +
    'const mod = await import("./controls.js");',
  [`${DIR}\\js\\controls.js`]: "export const c = 1;",
  [`${DIR}\\css-loader.js`]: "",
};

function stubDisk(modified: Record<string, number> = {}) {
  invokeCmdMock.mockImplementation((cmd: string, args?: { path?: string }) => {
    const path = (args?.path ?? "").replace(/\//g, "\\");
    if (cmd === CMD.FS_STAT) {
      return Promise.resolve({ size: 1, is_file: true, modified_ms: modified[path] ?? 1 });
    }
    if (cmd === CMD.FS_READ_TEXT_HEAD) {
      const text = TEXTS[path];
      if (text === undefined) return Promise.reject(new Error("not found"));
      return Promise.resolve({ text, truncated: false, total_size: text.length });
    }
    return Promise.resolve(undefined);
  });
}

function hotPreview() {
  return {
    ...newBrowserTab({ url: absolutePathToFileUrl(PAGE), uuid: "p1" }),
    state: BROWSER_TAB_STATE.HOT,
  };
}

/** 解析引用用的读盘 IPC 次数。 */
function readCalls(): number {
  return invokeCmdMock.mock.calls.filter(([cmd]) => cmd === CMD.FS_READ_TEXT_HEAD).length;
}

/** 先跑一次全量，建立基线。 */
async function withBaseline() {
  const tab = hotPreview();
  editorState.tabs = [tab];
  stubDisk();
  await reloadChangedLocalPreviews(null);
  reloadBrowserTab.mockClear();
  return tab;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  resetLocalPreviewReloadForTest();
  editorState.tabs = [];
});

afterEach(() => {
  resetLocalPreviewReloadForTest();
  vi.useRealTimers();
});

describe("localPreviewChainList", () => {
  it("沿 import / 动态 import 收集 js，贴图与跳转链接不在链上", async () => {
    stubDisk();
    const chain = (await localPreviewChainList(PAGE)).map((p) => p.replace(/\//g, "\\"));
    expect(chain).toEqual([
      `${DIR}\\js\\main.js`,
      `${DIR}\\js\\scene.js`,
      `${DIR}\\css-loader.js`,
      `${DIR}\\js\\controls.js`,
    ]);
  });
});

describe("reloadChangedLocalPreviews：引用链", () => {
  it("深层 import 的模块改了，防抖后重载一次", async () => {
    const tab = await withBaseline();
    const changed = `${DIR}\\js\\controls.js`;
    stubDisk({ [changed]: 2 });
    await expect(reloadChangedLocalPreviews([changed])).resolves.toBe(0);
    expect(reloadBrowserTab).not.toHaveBeenCalled();
    vi.advanceTimersByTime(PREVIEW_CHAIN_RELOAD_DEBOUNCE_MS - 1);
    expect(reloadBrowserTab).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(reloadBrowserTab).toHaveBeenCalledTimes(1);
    expect(reloadBrowserTab).toHaveBeenCalledWith(tab.id);
  });

  it("防抖期内连续改多个模块，只重载一次", async () => {
    await withBaseline();
    const a = `${DIR}\\js\\scene.js`;
    const b = `${DIR}\\js\\controls.js`;
    stubDisk({ [a]: 2 });
    await reloadChangedLocalPreviews([a]);
    vi.advanceTimersByTime(PREVIEW_CHAIN_RELOAD_DEBOUNCE_MS / 2);
    stubDisk({ [a]: 2, [b]: 3 });
    await reloadChangedLocalPreviews([b]);
    vi.advanceTimersByTime(PREVIEW_CHAIN_RELOAD_DEBOUNCE_MS);
    expect(reloadBrowserTab).toHaveBeenCalledTimes(1);
  });

  it("链上 js 引用的贴图改了不刷新", async () => {
    await withBaseline();
    const texture = `${DIR}\\textures\\wood.png`;
    stubDisk({ [texture]: 2 });
    await reloadChangedLocalPreviews([texture]);
    vi.advanceTimersByTime(PREVIEW_CHAIN_RELOAD_DEBOUNCE_MS * 2);
    expect(reloadBrowserTab).not.toHaveBeenCalled();
  });

  it("<a href> 指向的 html 改了不刷新", async () => {
    await withBaseline();
    const about = `${DIR}\\about.html`;
    stubDisk({ [about]: 2 });
    await reloadChangedLocalPreviews([about]);
    vi.advanceTimersByTime(PREVIEW_CHAIN_RELOAD_DEBOUNCE_MS * 2);
    expect(reloadBrowserTab).not.toHaveBeenCalled();
  });

  it("同目录下多个没被引用的 js 改了不刷新", async () => {
    await withBaseline();
    const unused = [`${DIR}\\js\\unused-a.js`, `${DIR}\\js\\unused-b.js`, `${DIR}\\other.js`];
    stubDisk(Object.fromEntries(unused.map((path) => [path, 2])));
    await reloadChangedLocalPreviews(unused);
    vi.advanceTimersByTime(PREVIEW_CHAIN_RELOAD_DEBOUNCE_MS * 2);
    expect(reloadBrowserTab).not.toHaveBeenCalled();
  });

  it("标签在防抖期内变 cold 或被关掉，到点不重载", async () => {
    const tab = await withBaseline();
    // main.js 是页面直接引用的（立即重载），这里用只在链上的模块。
    const changed = `${DIR}\\js\\scene.js`;
    stubDisk({ [changed]: 2 });
    await reloadChangedLocalPreviews([changed]);
    editorState.tabs = [{ ...tab, state: BROWSER_TAB_STATE.COLD }];
    vi.advanceTimersByTime(PREVIEW_CHAIN_RELOAD_DEBOUNCE_MS);
    expect(reloadBrowserTab).not.toHaveBeenCalled();
  });

  it("标签在防抖期内被关掉（从标签列表移除），到点不重载", async () => {
    await withBaseline();
    const changed = `${DIR}\\js\\scene.js`;
    stubDisk({ [changed]: 2 });
    await reloadChangedLocalPreviews([changed]);
    editorState.tabs = [];
    vi.advanceTimersByTime(PREVIEW_CHAIN_RELOAD_DEBOUNCE_MS);
    expect(reloadBrowserTab).not.toHaveBeenCalled();
  });
});

describe("reloadChangedLocalPreviews：按标签缓存引用链", () => {
  it("无关文件变化不重建引用链（不再读盘）", async () => {
    await withBaseline();
    invokeCmdMock.mockClear();
    const unrelated = [`${DIR}\\js\\unused.js`, "D:\\ws\\other\\README.md"];
    stubDisk(Object.fromEntries(unrelated.map((path) => [path, 2])));
    await reloadChangedLocalPreviews(unrelated);
    expect(readCalls()).toBe(0);
    expect(invokeCmdMock).not.toHaveBeenCalled();
    expect(reloadBrowserTab).not.toHaveBeenCalled();
  });

  it("链上文件变化会重建引用链，新增的 import 随之进链", async () => {
    await withBaseline();
    invokeCmdMock.mockClear();
    const controls = `${DIR}\\js\\controls.js`;
    const added = `${DIR}\\js\\added.js`;
    TEXTS[controls] = 'import "./added.js";';
    TEXTS[added] = "export const a = 1;";
    try {
      stubDisk({ [controls]: 2 });
      await reloadChangedLocalPreviews([controls]);
      expect(readCalls()).toBeGreaterThan(0);
      vi.advanceTimersByTime(PREVIEW_CHAIN_RELOAD_DEBOUNCE_MS);
      expect(reloadBrowserTab).toHaveBeenCalledTimes(1);
      reloadBrowserTab.mockClear();
      // 新进链的模块改了：用重建后的缓存就能命中。
      stubDisk({ [controls]: 2, [added]: 3 });
      await reloadChangedLocalPreviews([added]);
      vi.advanceTimersByTime(PREVIEW_CHAIN_RELOAD_DEBOUNCE_MS);
      expect(reloadBrowserTab).toHaveBeenCalledTimes(1);
    } finally {
      TEXTS[controls] = "export const c = 1;";
      delete TEXTS[added];
    }
  });

  it("路径未知（null）时总是重建", async () => {
    await withBaseline();
    invokeCmdMock.mockClear();
    await reloadChangedLocalPreviews(null);
    expect(readCalls()).toBeGreaterThan(0);
  });

  it("标签关闭或变 cold 后缓存被清，再变 hot 时重新解析", async () => {
    const tab = await withBaseline();
    expect(hasCachedWatchSetsForTest(tab.id)).toBe(true);
    editorState.tabs = [];
    await reloadChangedLocalPreviews([`${DIR}\\x.txt`]);
    expect(hasCachedWatchSetsForTest(tab.id)).toBe(false);

    editorState.tabs = [tab];
    await reloadChangedLocalPreviews(null);
    expect(hasCachedWatchSetsForTest(tab.id)).toBe(true);
    editorState.tabs = [{ ...tab, state: BROWSER_TAB_STATE.COLD }];
    await reloadChangedLocalPreviews([`${DIR}\\x.txt`]);
    expect(hasCachedWatchSetsForTest(tab.id)).toBe(false);

    // 重新变 hot：即使改动与页面无关，也要先解析一遍建立缓存。
    editorState.tabs = [tab];
    invokeCmdMock.mockClear();
    await reloadChangedLocalPreviews([`${DIR}\\x.txt`]);
    expect(readCalls()).toBeGreaterThan(0);
    expect(hasCachedWatchSetsForTest(tab.id)).toBe(true);
  });
});
