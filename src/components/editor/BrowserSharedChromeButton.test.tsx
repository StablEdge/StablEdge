/**
 * 浏览器标签工具条上的「在专用 Chrome 窗口打开」（`BrowserSharedChromeButton.tsx`）：
 * 只有 Linux 上画；只有网页地址能点；悬停说明讲明会到前面、会占键盘；
 * 点了调专用 Chrome 那条宿主命令；失败时在按钮旁显示原因，成功时提示用户自己切过去；
 * 提示 8 秒后消失、换了页面不再显示。
 * 宿主平台在这里显式切换，宿主命令是桩。
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";

const host = vi.hoisted(() => ({ linux: false }));
const invokeMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/hostPlatform")>()),
  isLinuxHost: () => host.linux,
}));
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeMock(...args),
}));

import { LINUX_CMD } from "../../platform/linuxCommands";
import { CommandError } from "../../platform/invoke";
import { BrowserSharedChromeButton } from "./BrowserSharedChromeButton";

const BUTTON_NAME = "在专用 Chrome 窗口打开";
/** `browser.sharedChrome.openHint` 的中文。 */
const OPEN_HINT =
  "在专用 Chrome 窗口打开这个网页。那是另一个窗口，打开时可能弹到最前面，并接走键盘输入。";
/** `browser.sharedChrome.opened` 的中文。 */
const OPENED = "已在专用 Chrome 窗口打开。没看到那个窗口的话，请自己切换过去。";
/** 提示在工具条上留多久，和组件里的常量一致。 */
const NOTICE_VISIBLE_MS = 8000;
const PAGE = "https://example.com/docs";
const OTHER_PAGE = "https://example.org/";

const notInstalled = () =>
  new CommandError({
    code: "BROWSER_TAB_OP_FAILED",
    message:
      "browser_tab_open_shared_browser: [AGENT_BROWSER_CHROME_NOT_INSTALLED] 这台电脑上没有找到 Google Chrome",
    retryable: false,
  });

describe("BrowserSharedChromeButton", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    host.linux = false;
    invokeMock.mockReset().mockResolvedValue(null);
  });

  it("非 Linux：什么都不画", () => {
    const { container } = render(<BrowserSharedChromeButton url={PAGE} className="" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("Linux：网页地址能点，点了把当前地址交给专用 Chrome 那条命令", async () => {
    host.linux = true;
    const user = userEvent.setup();
    render(<BrowserSharedChromeButton url={PAGE} className="" />);
    const button = screen.getByRole("button", { name: BUTTON_NAME });
    expect(button).toBeEnabled();
    await user.click(button);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith(LINUX_CMD.BROWSER_TAB_OPEN_SHARED_BROWSER, {
      url: PAGE,
    });
    await waitFor(() => expect(button).toBeEnabled());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Linux：空白页和本地文件上按钮禁用", () => {
    host.linux = true;
    const { rerender } = render(<BrowserSharedChromeButton url="about:blank" className="" />);
    expect(screen.getByRole("button", { name: BUTTON_NAME })).toBeDisabled();
    rerender(<BrowserSharedChromeButton url="file:///home/u/a.html" className="" />);
    expect(screen.getByRole("button", { name: BUTTON_NAME })).toBeDisabled();
  });

  it("Linux：失败时在按钮旁显示原因，按钮还能再点；换了页面提示不再显示", async () => {
    host.linux = true;
    invokeMock.mockRejectedValue(notInstalled());
    const user = userEvent.setup();
    const { rerender } = render(<BrowserSharedChromeButton url={PAGE} className="" />);
    const button = screen.getByRole("button", { name: BUTTON_NAME });
    await user.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent("没有安装 Google Chrome");
    expect(button).toBeEnabled();
    rerender(<BrowserSharedChromeButton url={OTHER_PAGE} className="" />);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Linux：悬停说明是 openHint，无障碍名称仍是 open", () => {
    host.linux = true;
    render(<BrowserSharedChromeButton url={PAGE} className="" />);
    const button = screen.getByRole("button", { name: BUTTON_NAME });
    expect(button).toHaveAttribute("title", OPEN_HINT);
    expect(button).toHaveAttribute("aria-label", BUTTON_NAME);
  });

  it("Linux：打开成功后在按钮旁提示自己切过去，不用表示失败的 alert", async () => {
    host.linux = true;
    const user = userEvent.setup();
    render(<BrowserSharedChromeButton url={PAGE} className="" />);
    await user.click(screen.getByRole("button", { name: BUTTON_NAME }));
    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent(OPENED);
    expect(status).toHaveAttribute("title", OPENED);
    expect(status).not.toHaveClass("text-danger");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Linux：成功提示 8 秒后消失", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      host.linux = true;
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(<BrowserSharedChromeButton url={PAGE} className="" />);
      await user.click(screen.getByRole("button", { name: BUTTON_NAME }));
      expect(await screen.findByRole("status")).toHaveTextContent(OPENED);
      act(() => {
        vi.advanceTimersByTime(NOTICE_VISIBLE_MS);
      });
      expect(screen.queryByRole("status")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("Linux：成功提示换了页面不再显示", async () => {
    host.linux = true;
    const user = userEvent.setup();
    const { rerender } = render(<BrowserSharedChromeButton url={PAGE} className="" />);
    await user.click(screen.getByRole("button", { name: BUTTON_NAME }));
    expect(await screen.findByRole("status")).toHaveTextContent(OPENED);
    rerender(<BrowserSharedChromeButton url={OTHER_PAGE} className="" />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("Linux：失败后再点一次成功，只剩成功那条", async () => {
    host.linux = true;
    invokeMock.mockRejectedValueOnce(notInstalled());
    const user = userEvent.setup();
    render(<BrowserSharedChromeButton url={PAGE} className="" />);
    const button = screen.getByRole("button", { name: BUTTON_NAME });
    await user.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent("没有安装 Google Chrome");
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect(await screen.findByRole("status")).toHaveTextContent(OPENED);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });
});
