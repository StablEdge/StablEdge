/**
 * 内嵌浏览器注入脚本（`BROWSER_NAV_INTERCEPT_SCRIPT_TEMPLATE`）的行为回归（ISSUE-0053）。
 *
 * 直接从宿主源码取出脚本，在桩 window 上执行：站点「先 `window.open()` 占位、再给
 * `location` 赋值」的二次跳转写法必须落成一次新标签请求，而不是拿到 null 抛错。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const RS_CONSTANTS = "src-tauri/src/commands/browser_tab/constants.rs";
const OPEN_SCHEME = "stabledge-open";
const PAGE_URL = "https://site.test/list/index.html";

interface StubWindow {
  closed: boolean;
  location: { href: string; assign: (url: string) => void } | string;
  focus: () => void;
}

interface FakeWindow {
  location: { href: string };
  open: (url?: string, target?: string, features?: string) => StubWindow | null;
}

function loadScript(): string {
  const source = readFileSync(resolve(RS_CONSTANTS), "utf8");
  const match = source.match(/BROWSER_NAV_INTERCEPT_SCRIPT_TEMPLATE: &str = r#"([\s\S]*?)"#;/);
  if (!match) throw new Error(`intercept template not found in ${RS_CONSTANTS}`);
  return match[1]
    .replaceAll("__STABLEDGE_DOWNLOAD_SCHEME__", "stabledge-download")
    .replaceAll("__STABLEDGE_LOGIN_DETECT_SCHEME__", "stabledge-login-detect")
    .replaceAll("__STABLEDGE_OPEN_SCHEME__", OPEN_SCHEME);
}

/** 执行脚本，返回被改写的 window 与原生 open 收到的调用。 */
function install(): { win: FakeWindow; calls: Array<[string, string | undefined]> } {
  const calls: Array<[string, string | undefined]> = [];
  const win: FakeWindow = {
    location: { href: PAGE_URL },
    open: (url, target) => {
      calls.push([String(url), target]);
      return null;
    },
  };
  const doc = { addEventListener: () => {} };
  new Function("window", "document", loadScript())(win, doc);
  return { win, calls };
}

/** 原生 open 收到的 `stabledge-open://tab?url=` 请求里解出真实地址。 */
function requestedUrls(calls: Array<[string, string | undefined]>): string[] {
  return calls
    .filter(([url]) => url.startsWith(`${OPEN_SCHEME}:`))
    .map(([url]) => new URL(url).searchParams.get("url") ?? "");
}

describe("browser nav intercept script", () => {
  it("window.open() 占位后给 location.href 赋值 → 发一次新标签请求", () => {
    const { win, calls } = install();
    const popup = win.open();
    expect(popup).not.toBeNull();
    expect(calls).toHaveLength(0);

    const location = popup?.location as { href: string };
    location.href = "/detail?id=1";
    expect(requestedUrls(calls)).toEqual(["https://site.test/detail?id=1"]);
    // 只认第一个地址：再次赋值不再多开标签。
    location.href = "/detail?id=2";
    expect(requestedUrls(calls)).toHaveLength(1);
  });

  it("window.open('about:blank', '_blank') 后整体赋值 location 同样生效", () => {
    const { win, calls } = install();
    const popup = win.open("about:blank", "_blank");
    expect(calls).toHaveLength(0);
    if (popup) popup.location = "https://other.test/a";
    expect(requestedUrls(calls)).toEqual(["https://other.test/a"]);
  });

  it("带地址的 window.open 立即请求新标签，并返回可调用的窗口对象", () => {
    const { win, calls } = install();
    const popup = win.open("https://other.test/b");
    expect(requestedUrls(calls)).toEqual(["https://other.test/b"]);
    expect(() => popup?.focus()).not.toThrow();
    expect(popup?.closed).toBe(false);
  });

  it("命名目标与宿主伪 scheme 原样交给原生 open", () => {
    const { win, calls } = install();
    win.open("https://other.test/frame", "result-frame");
    win.open("stabledge-login-detect://tab?domain=site.test");
    expect(calls).toEqual([
      ["https://other.test/frame", "result-frame"],
      ["stabledge-login-detect://tab?domain=site.test", "_blank"],
    ]);
  });
});
