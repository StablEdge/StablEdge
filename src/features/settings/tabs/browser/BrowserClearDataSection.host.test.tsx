/**
 * 「清除浏览数据」在 Linux 上的要求：宿主清内嵌网页标签和专用 Chrome 两份，有一份没成时
 * `BROWSER_DATA_CLEAR_FAILED` 的说明里写清是哪一份，这一页要把它显示出来。
 * 合入 046-2 后这一页各系统都在提示条里显示失败原因，不再按系统分开，这里只核 Linux 关心的那份原因。
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import { CMD } from "../../../../platform/commands";
import { CommandError } from "../../../../platform/invoke";

const invokeCmdMock = vi.hoisted(() => vi.fn());
vi.mock("../../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/invoke")>()),
  invokeCmd: invokeCmdMock,
}));
vi.mock("../../../../platform/accountScope", () => ({
  requireAccountScopeToken: () => "scope-token",
}));

import { useBrowserHistoryStore } from "../../../../stores/browserHistoryStore";
import { BrowserClearDataSection } from "./BrowserClearDataSection";

const CHROME_FAILED = "shared Chrome failed: no page; embedded browser tabs succeeded";

async function clearNow() {
  await userEvent.click(screen.getByRole("button", { name: "立即清除" }));
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "清除" }));
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invokeCmdMock.mockReset();
  invokeCmdMock.mockResolvedValue(null);
});

describe("清除浏览数据", () => {
  it("缓存、Cookie、浏览历史三个开关都在", () => {
    render(<BrowserClearDataSection />);
    expect(screen.getAllByRole("switch")).toHaveLength(3);
    expect(screen.getByRole("switch", { name: "缓存文件" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Cookie 与登录状态" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "浏览历史" })).toBeInTheDocument();
  });

  it("宿主报哪一份没清成，提示条里就有宿主给的原因；再清一次成了提示条消失、显示「已清除」", async () => {
    // 历史也勾上：缓存 / Cookie 没清成时历史照旧不清，和原来的顺序一样。
    const clear = vi.fn();
    useBrowserHistoryStore.setState({ clear });
    invokeCmdMock.mockRejectedValueOnce(
      new CommandError({
        code: "BROWSER_DATA_CLEAR_FAILED",
        message: CHROME_FAILED,
        retryable: false,
      }),
    );
    render(<BrowserClearDataSection />);
    await userEvent.click(screen.getByRole("switch", { name: "浏览历史" }));
    await clearNow();
    const failure = await screen.findByRole("alert");
    expect(failure).toHaveTextContent(CHROME_FAILED);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(clear).not.toHaveBeenCalled();

    await clearNow();
    await waitFor(() => expect(screen.getByText("已清除")).toBeInTheDocument());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(clear).toHaveBeenCalledTimes(1);
    expect(invokeCmdMock).toHaveBeenLastCalledWith(CMD.BROWSER_DATA_CLEAR, {
      kinds: { cache: true, cookies: false },
      scopeToken: "scope-token",
    });
  });
});
