/**
 * editorStore 浏览器标签运行期动作测试（`browserTabActions` 切片）：URL 归一化与
 * 去重、地址栏历史前进/后退/截断、非法 scheme 拒绝、关闭销毁 WebView。
 *
 * 与 `editorStore.test.ts` 拆分以满足单文件 <500 行硬护栏；两者共用 invokeCmd 桩。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { HOME_TAB_ID } from "../components/editor/constants";
import { useEditorStore } from "./editorStore";
import type { BrowserEditorTab } from "./editorTabs";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
  CommandError: { is: () => false },
}));

/** 取第一个浏览器标签。 */
function firstBrowser(): BrowserEditorTab {
  const t = useEditorStore.getState().tabs.find((x) => x.kind === "browser");
  if (!t || t.kind !== "browser") throw new Error("no browser tab");
  return t;
}

beforeEach(() => {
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

describe("editorStore browser tabs", () => {
  it("openBrowserTab normalizes the url, activates, and dedupes by url", () => {
    useEditorStore.getState().openBrowserTab({ url: "example.com" });
    const b = firstBrowser();
    expect(b.url).toBe("https://example.com/");
    expect(useEditorStore.getState().activeKey).toBe(b.id);
    // 同一归一化 URL 再开 → 不新建，仅复用。
    useEditorStore.getState().openBrowserTab({ url: "https://example.com" });
    expect(useEditorStore.getState().tabs.filter((t) => t.kind === "browser")).toHaveLength(1);
  });

  it("navigate pushes history; native back/forward sync via host nav callback", () => {
    useEditorStore.getState().openBrowserTab({ url: "https://a.com" });
    const id = firstBrowser().id;
    useEditorStore.getState().navigateBrowserTab(id, "https://b.com");
    useEditorStore.getState().navigateBrowserTab(id, "https://c.com");
    expect(firstBrowser().url).toBe("https://c.com/");
    expect(firstBrowser().history).toEqual(["https://a.com/", "https://b.com/", "https://c.com/"]);
    // 后退/前进委托给宿主原生 history，状态由 on_navigation 回传
    // （applyBrowserNavigation）按相邻历史项追平游标，而非前端同步改写。
    useEditorStore.getState().browserGoBack(id);
    useEditorStore.getState().applyBrowserNavigation(id, "https://b.com/");
    expect(firstBrowser().url).toBe("https://b.com/");
    expect(firstBrowser().historyIndex).toBe(1);
    useEditorStore.getState().browserGoForward(id);
    useEditorStore.getState().applyBrowserNavigation(id, "https://c.com/");
    expect(firstBrowser().url).toBe("https://c.com/");
    expect(firstBrowser().historyIndex).toBe(2);
    // 在中段导航会截断 forward 分支。
    useEditorStore.getState().browserGoBack(id);
    useEditorStore.getState().applyBrowserNavigation(id, "https://b.com/");
    useEditorStore.getState().navigateBrowserTab(id, "https://d.com");
    expect(firstBrowser().history).toEqual(["https://a.com/", "https://b.com/", "https://d.com/"]);
  });

  it("rejects an invalid url with INVALID_URL and keeps the current url", () => {
    useEditorStore.getState().openBrowserTab({ url: "https://a.com" });
    const id = firstBrowser().id;
    useEditorStore.getState().navigateBrowserTab(id, "ftp://x.io");
    expect(firstBrowser().error).toBe("INVALID_URL");
    expect(firstBrowser().url).toBe("https://a.com/");
  });

  it.each(["javascript:alert(1)", "tauri://localhost/", "asset://localhost/x"])(
    "still rejects %s after file urls are allowed",
    (url) => {
      useEditorStore.getState().openBrowserTab({ url: "https://a.com" });
      const id = firstBrowser().id;
      useEditorStore.getState().navigateBrowserTab(id, url);
      expect(firstBrowser().error).toBe("INVALID_URL");
      expect(firstBrowser().url).toBe("https://a.com/");
    },
  );

  it("navigates to a file url (host checks the workspace scope)", () => {
    useEditorStore.getState().openBrowserTab({ url: "https://a.com" });
    const id = firstBrowser().id;
    useEditorStore.getState().navigateBrowserTab(id, "file:///d:/ws/site/index.html");
    expect(firstBrowser().error).toBeNull();
    expect(firstBrowser().url).toBe("file:///D:/ws/site/index.html");
  });

  it("dedupes file urls ignoring drive letter case and #fragment", () => {
    useEditorStore.getState().openBrowserTab({ url: "file:///D:/ws/site/index.html" });
    useEditorStore.getState().openBrowserTab({ url: "file:///d:/ws/site/index.html#top" });
    expect(useEditorStore.getState().tabs.filter((t) => t.kind === "browser")).toHaveLength(1);
    useEditorStore.getState().openBrowserTab({ url: "file:///D:/ws/site/other.html" });
    expect(useEditorStore.getState().tabs.filter((t) => t.kind === "browser")).toHaveLength(2);
  });

  it("applyBrowserTitle replaces the domain-derived title; blank titles are ignored", () => {
    useEditorStore.getState().openBrowserTab({ url: "https://example.com" });
    const id = firstBrowser().id;
    // 初始标签名为域名推断兜底。
    expect(firstBrowser().title).toBe("example.com");
    // 宿主 on_document_title_changed 回传真实 document.title。
    useEditorStore.getState().applyBrowserTitle(id, "Example Domain");
    expect(firstBrowser().title).toBe("Example Domain");
    // 空串 / 纯空白忽略，不覆盖已有标题。
    useEditorStore.getState().applyBrowserTitle(id, "   ");
    expect(firstBrowser().title).toBe("Example Domain");
  });

  it("closeTab on a browser tab issues BROWSER_TAB_CLOSE", async () => {
    useEditorStore.getState().openBrowserTab({ url: "https://a.com" });
    const id = firstBrowser().id;
    useEditorStore.getState().closeTab(id);
    await vi.waitFor(() => {
      expect(invokeCmdMock).toHaveBeenCalledWith(CMD.BROWSER_TAB_CLOSE, expect.anything());
    });
    expect(useEditorStore.getState().tabs).toEqual([
      expect.objectContaining({ id: HOME_TAB_ID, kind: "home" }),
    ]);
    expect(useEditorStore.getState().activeKey).toBe(HOME_TAB_ID);
  });
});
