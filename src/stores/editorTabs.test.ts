import i18n from "i18next";
import { describe, expect, it, beforeAll } from "vitest";
import {
  newBrowserTab,
  newFileTab,
  newSubAgentTab,
  isFileTab,
  isBrowserTab,
  isSubAgentTab,
  browserTabId,
  browserWebviewTabId,
  subAgentTabId,
  normalizeBrowserUrl,
  resolveAddressBarUrl,
  deriveBrowserTitle,
  absolutePathToFileUrl,
  selectHotTabsToDemote,
  type BrowserEditorTab,
} from "./editorTabs";
import { normalizeFileUrl, normalizeNavigableUrl, sameTabUrl } from "./browserUrl";
import { BROWSER_TAB_STATE, BROWSER_SITE_POLICY } from "../components/editor/constants";
import { tEditor } from "../i18n/t";
import zhCnEditor from "../i18n/locales/zh-CN/editor.json";

const TEST_LOCALE = "zh-CN";
const EDITOR_NS = "editor";
const NEW_TAB_TITLE_KEY = "browser.newTabTitle";

// 只装 editor 一个 namespace：`initI18n` 会经 `import("../i18n")` eager 拉全部语种的
// 234 份 locale JSON 和 13 份 antd / dayjs 语言包，全量并发下光模块加载就 3.6–42.5s，
// 超过 10s 的 hook 超时（T-0451）。这里的被测函数只读 editor 文案。
beforeAll(async () => {
  await i18n.init({
    lng: TEST_LOCALE,
    ns: [EDITOR_NS],
    defaultNS: EDITOR_NS,
    resources: { [TEST_LOCALE]: { [EDITOR_NS]: zhCnEditor } },
  });
});

describe("editorTabs model factories", () => {
  it("file tab id equals its path and is classified as a file tab", () => {
    const tab = newFileTab("/ws/a.ts");
    expect(tab.id).toBe("/ws/a.ts");
    expect(tab.kind).toBe("file");
    expect(tab.fileKind).toBe("text");
    expect(isFileTab(tab)).toBe(true);
    expect(isBrowserTab(tab)).toBe(false);
  });

  it("browser tab id carries the browser: prefix; webview tab id strips it", () => {
    const tab = newBrowserTab({ url: "https://example.com", uuid: "abc-123" });
    expect(tab.id).toBe(browserTabId("abc-123"));
    expect(tab.id).toBe("browser:abc-123");
    expect(browserWebviewTabId(tab.id)).toBe("abc-123");
    expect(tab.webviewLabel).toBe("browser-tab-abc-123");
    // 新标签尚未创建 WebView：初始 cold（hot ⟺ WebView 存在）。
    expect(tab.state).toBe(BROWSER_TAB_STATE.COLD);
    expect(tab.policy).toBe(BROWSER_SITE_POLICY.EXTERNAL);
    expect(tab.history).toEqual(["https://example.com"]);
    expect(tab.historyIndex).toBe(0);
  });

  it("derives the browser tab title from the url host when none is given", () => {
    expect(newBrowserTab({ url: "https://www.github.com/a/b" }).title).toBe("github.com");
    expect(newBrowserTab({ url: "https://example.com", title: "显式名" }).title).toBe("显式名");
  });

  it("sub_agent tab id carries the subagent: prefix and is discriminated correctly", () => {
    const tab = newSubAgentTab("w-1", "调研任务");
    expect(tab.id).toBe(subAgentTabId("w-1"));
    expect(tab.id).toBe("subagent:w-1");
    expect(tab.kind).toBe("sub_agent");
    expect(tab.workerId).toBe("w-1");
    expect(tab.title).toBe("调研任务");
    expect(isSubAgentTab(tab)).toBe(true);
    expect(isFileTab(tab)).toBe(false);
    expect(isBrowserTab(tab)).toBe(false);
  });
});

describe("deriveBrowserTitle", () => {
  it("uses host (sans www) for http/https", () => {
    expect(deriveBrowserTitle("https://www.example.com/x?y=1")).toBe("example.com");
    expect(deriveBrowserTitle("http://sub.domain.io")).toBe("sub.domain.io");
  });

  it("uses the filename for file: urls", () => {
    expect(deriveBrowserTitle("file:///D:/ws/preview.html")).toBe("preview.html");
    expect(deriveBrowserTitle(`file:///D:/ws/${encodeURIComponent("首页.html")}`)).toBe(
      "首页.html",
    );
  });

  it("falls back to the default name for about/data/garbage", () => {
    // 文案确实取自 zh-CN 语言包，而不是 i18n 未初始化时回显的 key。
    expect(tEditor(NEW_TAB_TITLE_KEY)).toBe(zhCnEditor[NEW_TAB_TITLE_KEY]);
    expect(tEditor(NEW_TAB_TITLE_KEY)).not.toBe(NEW_TAB_TITLE_KEY);
    expect(deriveBrowserTitle("about:blank")).toBe(tEditor("browser.newTabTitle"));
    expect(deriveBrowserTitle("data:text/html,<h1>x</h1>")).toBe(tEditor("browser.newTabTitle"));
    expect(deriveBrowserTitle("not a url")).toBe(tEditor("browser.newTabTitle"));
  });
});

describe("normalizeBrowserUrl", () => {
  it("prepends https:// when scheme is missing", () => {
    expect(normalizeBrowserUrl("example.com")).toBe("https://example.com/");
  });

  it("keeps allowed schemes", () => {
    expect(normalizeBrowserUrl("http://x.io/a")).toBe("http://x.io/a");
    expect(normalizeBrowserUrl("https://x.io")).toBe("https://x.io/");
    expect(normalizeBrowserUrl("about:blank")).toBe("about:blank");
  });

  it("rejects local / unknown schemes and blanks", () => {
    expect(normalizeBrowserUrl("file:///etc/passwd")).toBeNull();
    expect(normalizeBrowserUrl("tauri://localhost/")).toBeNull();
    expect(normalizeBrowserUrl("ftp://x.io")).toBeNull();
    expect(normalizeBrowserUrl("   ")).toBeNull();
  });
});

describe("normalizeFileUrl / normalizeNavigableUrl / sameTabUrl", () => {
  it("upper-cases the drive letter and accepts backslash paths", () => {
    expect(normalizeFileUrl("file:///d:/ws/a.html")).toBe("file:///D:/ws/a.html");
    expect(normalizeFileUrl("file:///D:\\ws\\a.html")).toBe("file:///D:/ws/a.html");
    expect(normalizeFileUrl("FILE:///home/u/a.html")).toBe("file:///home/u/a.html");
  });

  it("keeps the #fragment for navigation but ignores it for tab identity", () => {
    expect(normalizeFileUrl("file:///d:/ws/a.html#top")).toBe("file:///D:/ws/a.html#top");
    expect(sameTabUrl("file:///D:/ws/a.html", "file:///d:/ws/a.html#top")).toBe(true);
    expect(sameTabUrl("file:///D:/ws/a.html", "file:///D:/ws/b.html")).toBe(false);
    expect(sameTabUrl("https://x.io/a#1", "https://x.io/a#2")).toBe(false);
  });

  it("returns null for invalid / non-file input", () => {
    expect(normalizeFileUrl("file://")).toBeNull();
    expect(normalizeFileUrl("file:///")).toBeNull();
    expect(normalizeFileUrl("https://x.io/a.html")).toBeNull();
    expect(normalizeFileUrl("   ")).toBeNull();
  });

  it("only widens file:, other schemes keep the whitelist behaviour", () => {
    expect(normalizeNavigableUrl("file:///d:/ws/a.html")).toBe("file:///D:/ws/a.html");
    expect(normalizeNavigableUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeNavigableUrl("tauri://localhost/")).toBeNull();
    expect(normalizeNavigableUrl("ftp://x.io")).toBeNull();
    // data: 本来就在白名单内（与宿主一致），行为不变。
    expect(normalizeNavigableUrl("data:text/html,x")).toBe(normalizeBrowserUrl("data:text/html,x"));
  });

  it("address bar accepts a file url instead of searching it", () => {
    expect(resolveAddressBarUrl("file:///d:/ws/site/index.html", "google")).toBe(
      "file:///D:/ws/site/index.html",
    );
  });
});

describe("resolveAddressBarUrl", () => {
  it("navigates to URL-shaped input as-is", () => {
    expect(resolveAddressBarUrl("example.com")).toBe("https://example.com/");
    expect(resolveAddressBarUrl("http://x.io/a")).toBe("http://x.io/a");
    // 注意：`localhost:3000` 这种带端口的写法会被 `normalizeBrowserUrl` 的 scheme
    // 探测规则误判成 `localhost:` scheme（不在白名单），这是既有行为，未变更；
    // 此处只验证不带冒号端口的 localhost 路径能正常导航。
    expect(resolveAddressBarUrl("localhost/app")).toBe("https://localhost/app");
  });

  it("treats keyword input as a search query with the selected engine", () => {
    expect(resolveAddressBarUrl("how to use rust", "google")).toBe(
      "https://www.google.com/search?q=how%20to%20use%20rust",
    );
    expect(resolveAddressBarUrl("天气", "bing")).toBe(
      `https://www.bing.com/search?q=${encodeURIComponent("天气")}`,
    );
  });

  it("defaults to baidu when no engine id is given", () => {
    expect(resolveAddressBarUrl("react hooks")).toBe(
      `https://www.baidu.com/s?wd=${encodeURIComponent("react hooks")}`,
    );
  });

  it("falls back to search when a single word has no dot (ambiguous host)", () => {
    expect(resolveAddressBarUrl("baidu", "google")).toBe("https://www.google.com/search?q=baidu");
  });

  it("returns null only for blank input", () => {
    expect(resolveAddressBarUrl("   ")).toBeNull();
    expect(resolveAddressBarUrl("")).toBeNull();
  });
});

describe("absolutePathToFileUrl", () => {
  it("converts a Windows absolute path to a file:// url with a leading slash", () => {
    expect(absolutePathToFileUrl("D:\\ws\\preview.html")).toBe("file:///D:/ws/preview.html");
  });

  it("converts a POSIX absolute path to a file:// url", () => {
    expect(absolutePathToFileUrl("/home/u/site/index.html")).toBe("file:///home/u/site/index.html");
  });

  it("percent-encodes spaces and unicode but keeps separators and drive colon", () => {
    expect(absolutePathToFileUrl("D:\\my docs\\首页.html")).toBe(
      `file:///D:/my%20docs/${encodeURIComponent("首页.html")}`,
    );
  });

  it("yields a parseable file: url whose path round-trips", () => {
    const url = absolutePathToFileUrl("D:\\ws\\a b\\index.html");
    const parsed = new URL(url);
    expect(parsed.protocol).toBe("file:");
    expect(decodeURIComponent(parsed.pathname)).toBe("/D:/ws/a b/index.html");
  });

  it("strips the Windows verbatim prefix instead of encoding it into the url", () => {
    // 实测故障：产物落库时存的是 canonicalize 的结果，点「渲染」跳到
    // `file:////%3F/D:/…`（`?` 被编码成 `%3F`）——页面打不开。
    expect(absolutePathToFileUrl("\\\\?\\D:\\全局测试2\\报告.html")).toBe(
      absolutePathToFileUrl("D:\\全局测试2\\报告.html"),
    );
    expect(absolutePathToFileUrl("\\\\?\\D:\\ws\\a.html")).not.toContain("%3F");
  });

  it("maps a verbatim UNC path back onto the plain UNC form", () => {
    expect(absolutePathToFileUrl("\\\\?\\UNC\\srv\\share\\a.html")).toBe(
      absolutePathToFileUrl("\\\\srv\\share\\a.html"),
    );
  });
});

describe("selectHotTabsToDemote (LRU)", () => {
  function hot(uuid: string, lastAccessed: number, keepAlive = false): BrowserEditorTab {
    return {
      ...newBrowserTab({ url: `https://x/${uuid}`, uuid }),
      state: BROWSER_TAB_STATE.HOT,
      lastAccessed,
      keepAlive,
    };
  }

  it("returns nothing when hot count is within the limit", () => {
    const tabs = [hot("a", 1), hot("b", 2)];
    expect(selectHotTabsToDemote(tabs, "browser:b", 3)).toEqual([]);
  });

  it("demotes the least-recently-used non-active tabs over the limit", () => {
    const tabs = [hot("a", 10), hot("b", 30), hot("c", 20), hot("d", 40)];
    // active = d, max = 2 → must demote 2 of {a,b,c}; LRU order a(10), c(20).
    const victims = selectHotTabsToDemote(tabs, "browser:d", 2).map((t) => t.id);
    expect(victims).toEqual(["browser:a", "browser:c"]);
  });

  it("never demotes the active tab or keepAlive tabs", () => {
    const tabs = [hot("a", 1, true), hot("b", 2), hot("c", 3)];
    // active = c, max = 1 → only b is eligible (a is keepAlive, c is active).
    const victims = selectHotTabsToDemote(tabs, "browser:c", 1).map((t) => t.id);
    expect(victims).toEqual(["browser:b"]);
  });

  it("ignores non-hot tabs in the count", () => {
    const cold = { ...hot("a", 1), state: BROWSER_TAB_STATE.COLD };
    const tabs = [cold, hot("b", 2), hot("c", 3)];
    expect(selectHotTabsToDemote(tabs, "browser:c", 3)).toEqual([]);
  });
});
