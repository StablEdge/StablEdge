/**
 * Linux 上「在专用 Chrome 窗口打开」（宿主命令 `browser_tab_open_shared_browser`，
 * `src-tauri/src/commands/browser_tab/shared_browser.rs`）。
 *
 * 专用 Chrome 是应用自己起的一个用户看得见的 Google Chrome 窗口，资料目录和用户平时用的 Chrome
 * 分开；全应用一个，没开着就启动，开着就在里面加一个标签（规则见 `docs/agent-browser-edge-cdp.md`
 * §3.1）。只有 Linux 有。这是内嵌浏览器标签之外附加的一个动作：网页照旧开在内嵌标签里，
 * 地址栏回车不走这里。这个窗口只由用户点开，Agent 不用它。
 *
 * 按钮（`components/editor/BrowserSharedChromeButton.tsx`）的悬停说明讲明那是另一个窗口，打开时
 * 可能弹到最前面、接走键盘输入；开成之后在工具条上提示用户没看到那个窗口就自己切过去，因为没有
 * 可靠办法把那个窗口带到前台。
 *
 * 宿主失败时 code 统一是 `BROWSER_TAB_OP_FAILED`，没装 Chrome、版本太旧、snap 版、资料目录被占这四种在
 * message 里带 `[CODE]` 标记（`docs/error-codes.md` §191），这里按标记换成界面文案的键。
 */
import { LINUX_CMD } from "./linuxCommands";
import { isLinuxHost } from "./hostPlatform";
import { CommandError, invokeCmd } from "./invoke";
import { logger } from "./log";

const LOG = "sharedChrome";

/** 宿主 message 里的标记 → 文案键（`editor` 命名空间）。 */
const FAILURE_KEYS: ReadonlyArray<readonly [code: string, key: string]> = [
  ["AGENT_BROWSER_CHROME_NOT_INSTALLED", "browser.sharedChrome.notInstalled"],
  ["AGENT_BROWSER_CHROME_TOO_OLD", "browser.sharedChrome.tooOld"],
  ["AGENT_BROWSER_CHROME_PACKAGING_UNSUPPORTED", "browser.sharedChrome.packagingUnsupported"],
  ["AGENT_BROWSER_CHROME_PROFILE_BUSY", "browser.sharedChrome.profileBusy"],
];

/** 没有带已登记标记的失败（比如正在切换账号、启动超时）用这一句。 */
export const SHARED_CHROME_FAILED_KEY = "browser.sharedChrome.failed";

/** 开成之后在工具条上提示用户自己切到那个窗口去的一句。 */
export const SHARED_CHROME_OPENED_KEY = "browser.sharedChrome.opened";

/** 能开到专用 Chrome 里的只有网页地址，和宿主 `shared_browser.rs` 的 `WEB_SCHEMES` 一致。 */
const WEB_URL_RE = /^https?:\/\//i;

/** 这台机器上有没有专用 Chrome 这个动作；`linux` 不传按本机判定。 */
export function sharedChromeAvailable(linux: boolean = isLinuxHost()): boolean {
  return linux;
}

/** 这个地址能不能开到专用 Chrome 里（空白页、本地文件、`data:` 都不能）。 */
export function canOpenInSharedChrome(url: string): boolean {
  return WEB_URL_RE.test(url);
}

/** 宿主的失败信息对应哪一句界面文案。 */
export function sharedChromeFailureKey(message: string): string {
  for (const [code, key] of FAILURE_KEYS) {
    if (message.includes(`[${code}]`)) return key;
  }
  return SHARED_CHROME_FAILED_KEY;
}

/**
 * 在专用 Chrome 窗口里新开一个标签打开 `url`。成功返回 `null`，失败返回要显示的文案键；不上抛。
 * 日志只记宿主的失败信息，不记地址。
 */
export async function openInSharedChrome(url: string): Promise<string | null> {
  try {
    await invokeCmd(LINUX_CMD.BROWSER_TAB_OPEN_SHARED_BROWSER, { url });
    return null;
  } catch (e) {
    const message = CommandError.is(e) ? e.message : String(e);
    logger.warn(`[${LOG}] open failed: ${message}`);
    return sharedChromeFailureKey(message);
  }
}
