/**
 * Linux 上「在专用 Chrome 窗口打开」的前端这一层（`sharedChrome.ts`）：哪台机器上有这个动作、
 * 哪些地址能开、宿主的失败信息换成哪一句文案、调的是哪条宿主命令。宿主命令在这里是桩。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import enEditor from "../i18n/locales/en-US/editor.json";
import zhEditor from "../i18n/locales/zh-CN/editor.json";

const host = vi.hoisted(() => ({ linux: false }));
const invokeMock = vi.hoisted(() => vi.fn());

vi.mock("./hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./hostPlatform")>()),
  isLinuxHost: () => host.linux,
}));
vi.mock("./invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeMock(...args),
}));

import { LINUX_CMD } from "./linuxCommands";
import { CommandError } from "./invoke";
import {
  SHARED_CHROME_FAILED_KEY,
  canOpenInSharedChrome,
  openInSharedChrome,
  sharedChromeAvailable,
  sharedChromeFailureKey,
} from "./sharedChrome";

const NOT_INSTALLED_KEY = "browser.sharedChrome.notInstalled";
const TOO_OLD_KEY = "browser.sharedChrome.tooOld";
const PACKAGING_KEY = "browser.sharedChrome.packagingUnsupported";
const PROFILE_BUSY_KEY = "browser.sharedChrome.profileBusy";
const OPEN_KEY = "browser.sharedChrome.open";

const OP = "browser_tab_open_shared_browser";
const hostFailure = (message: string) =>
  new CommandError({ code: "BROWSER_TAB_OP_FAILED", message, retryable: false });

beforeEach(() => {
  host.linux = false;
  invokeMock.mockReset().mockResolvedValue(null);
});

describe("sharedChromeAvailable", () => {
  it("只有 Linux 上有这个动作", () => {
    expect(sharedChromeAvailable(true)).toBe(true);
    expect(sharedChromeAvailable(false)).toBe(false);
  });

  it("不传平台时按本机判定", () => {
    expect(sharedChromeAvailable()).toBe(false);
    host.linux = true;
    expect(sharedChromeAvailable()).toBe(true);
  });
});

describe("canOpenInSharedChrome", () => {
  it("网页地址能开", () => {
    expect(canOpenInSharedChrome("https://example.com/a?b=1")).toBe(true);
    expect(canOpenInSharedChrome("http://localhost:8080/")).toBe(true);
    expect(canOpenInSharedChrome("HTTPS://EXAMPLE.COM/")).toBe(true);
  });

  it("空白页、本地文件、data 和别的 scheme 都不能开", () => {
    for (const url of [
      "",
      "about:blank",
      "file:///home/u/a.html",
      "data:text/html,<b>x</b>",
      "chrome://settings/",
      "example.com",
    ]) {
      expect(canOpenInSharedChrome(url), url).toBe(false);
    }
  });
});

describe("sharedChromeFailureKey", () => {
  it("带已登记标记的失败各有一句", () => {
    expect(sharedChromeFailureKey(`${OP}: [AGENT_BROWSER_CHROME_NOT_INSTALLED] x`)).toBe(
      NOT_INSTALLED_KEY,
    );
    expect(sharedChromeFailureKey(`${OP}: [AGENT_BROWSER_CHROME_TOO_OLD] x`)).toBe(TOO_OLD_KEY);
    expect(sharedChromeFailureKey(`${OP}: [AGENT_BROWSER_CHROME_PACKAGING_UNSUPPORTED] x`)).toBe(
      PACKAGING_KEY,
    );
    expect(sharedChromeFailureKey(`${OP}: [AGENT_BROWSER_CHROME_PROFILE_BUSY] x`)).toBe(
      PROFILE_BUSY_KEY,
    );
  });

  it("别的失败用兜底的一句；标记不带方括号不算", () => {
    expect(sharedChromeFailureKey(`${OP}: launch timed out`)).toBe(SHARED_CHROME_FAILED_KEY);
    expect(sharedChromeFailureKey("AGENT_BROWSER_CHROME_TOO_OLD")).toBe(SHARED_CHROME_FAILED_KEY);
    expect(sharedChromeFailureKey("")).toBe(SHARED_CHROME_FAILED_KEY);
  });
});

describe("openInSharedChrome", () => {
  it("调的是专用 Chrome 那条命令，成功返回 null", async () => {
    await expect(openInSharedChrome("https://example.com/")).resolves.toBeNull();
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith(LINUX_CMD.BROWSER_TAB_OPEN_SHARED_BROWSER, {
      url: "https://example.com/",
    });
  });

  it("宿主报错时不上抛，返回对应的文案键", async () => {
    invokeMock.mockRejectedValue(
      hostFailure(`${OP}: [AGENT_BROWSER_CHROME_NOT_INSTALLED] 这台电脑上没有找到 Google Chrome`),
    );
    await expect(openInSharedChrome("https://example.com/")).resolves.toBe(NOT_INSTALLED_KEY);
  });

  it("不是宿主结构化错误的失败也不上抛，用兜底的一句", async () => {
    invokeMock.mockRejectedValue(new Error("transport closed"));
    await expect(openInSharedChrome("https://example.com/")).resolves.toBe(
      SHARED_CHROME_FAILED_KEY,
    );
  });
});

describe("这个动作的中英文案", () => {
  const keys = [
    OPEN_KEY,
    NOT_INSTALLED_KEY,
    TOO_OLD_KEY,
    PROFILE_BUSY_KEY,
    SHARED_CHROME_FAILED_KEY,
  ];
  const text = (bundle: unknown, key: string) => (bundle as Record<string, string>)[key];

  it("五个键中英都有字", () => {
    for (const key of keys) {
      expect(text(zhEditor, key), key).toBeTruthy();
      expect(text(enEditor, key), key).toBeTruthy();
    }
  });

  it("按钮的名字和「在系统浏览器打开」分得开", () => {
    expect(text(zhEditor, OPEN_KEY)).toBe("在专用 Chrome 窗口打开");
    expect(text(zhEditor, OPEN_KEY)).not.toBe(text(zhEditor, "browser.openExternal"));
    expect(text(enEditor, OPEN_KEY)).toBe("Open in the dedicated Chrome window");
  });
});
