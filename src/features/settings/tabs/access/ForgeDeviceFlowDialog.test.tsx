import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ForgeOAuthStart } from "../../../../generated/commands";
import { initI18n } from "../../../../i18n";

type PollResult =
  | { status: "pending" }
  | { status: "done"; account: unknown }
  | { status: "error"; notice: { key: string; params?: Record<string, unknown> } };

const mocks = vi.hoisted(() => ({
  copyText: vi.fn(async () => true),
  pollDeviceFlow: vi.fn(async (): Promise<PollResult> => ({ status: "pending" })),
  cancelDeviceFlow: vi.fn(),
  startDeviceFlow: vi.fn(() => new Promise<never>(() => {})),
  importFromGh: vi.fn(async (): Promise<{ key: string } | null> => null),
  importFromGlab: vi.fn(async (): Promise<{ key: string } | null> => null),
  openUrl: vi.fn(),
}));
vi.mock("../../../../components/Chat/messageText", () => ({ copyText: mocks.copyText }));
vi.mock("../../../git-actions/forgeOnboard", () => ({
  DEVICE_POLL_MS: 2_000,
  pollDeviceFlow: mocks.pollDeviceFlow,
  cancelDeviceFlow: mocks.cancelDeviceFlow,
  startDeviceFlow: mocks.startDeviceFlow,
  importFromGh: mocks.importFromGh,
  importFromGlab: mocks.importFromGlab,
}));
vi.mock("../../../git-actions/forgeStore", () => ({ openUrl: mocks.openUrl }));

import { ForgeDeviceFlowDialog } from "./ForgeDeviceFlowDialog";
import { ForgeQuickConnect } from "./ForgeQuickConnect";

const START = {
  flowId: "flow-1",
  userCode: "ABCD-1234",
  verificationUrl: "https://github.com/login/device",
  interval: 5,
} as unknown as ForgeOAuthStart;

describe("ForgeDeviceFlowDialog", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });
  afterEach(() => {
    vi.useRealTimers();
    mocks.pollDeviceFlow.mockReset();
    mocks.pollDeviceFlow.mockImplementation(async () => ({ status: "pending" }));
    mocks.cancelDeviceFlow.mockClear();
  });

  // 实机：GitHub 网页已显示授权成功，弹窗却停在「等待授权」。取到结果时账号先进了列表，外层重渲染换了
  // `onDone`；查询不能因此重起、把刚取到的「已完成」丢掉。
  it("查询途中外层换了 onDone：取到「已完成」照样收尾，且不再多查一次", async () => {
    vi.useFakeTimers();
    let resolvePoll: (result: PollResult) => void = () => {};
    mocks.pollDeviceFlow.mockImplementationOnce(
      () => new Promise<PollResult>((resolve) => (resolvePoll = resolve)),
    );
    const first = vi.fn();
    const latest = vi.fn();
    const { rerender } = render(
      <ForgeDeviceFlowDialog start={START} onDone={first} onClose={() => {}} />,
    );
    await act(async () => {
      vi.advanceTimersByTime(5_000);
    });
    expect(mocks.pollDeviceFlow).toHaveBeenCalledTimes(1);

    rerender(<ForgeDeviceFlowDialog start={START} onDone={latest} onClose={() => {}} />);
    await act(async () => {
      resolvePoll({ status: "done", account: {} });
    });
    expect(latest).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(mocks.pollDeviceFlow).toHaveBeenCalledTimes(1);
  });

  it("还在等授权时外层重渲染：不重置查询节奏", async () => {
    vi.useFakeTimers();
    const { rerender } = render(
      <ForgeDeviceFlowDialog start={START} onDone={() => {}} onClose={() => {}} />,
    );
    // 第 4 秒重渲染一次（比 5 秒的查询间隔短）：以前计时器会被重置，到第 8 秒还没查过。
    await act(async () => {
      vi.advanceTimersByTime(4_000);
    });
    rerender(<ForgeDeviceFlowDialog start={START} onDone={() => {}} onClose={() => {}} />);
    await act(async () => {
      vi.advanceTimersByTime(4_000);
    });
    expect(mocks.pollDeviceFlow).toHaveBeenCalledTimes(1);
  });

  it("关闭弹窗：还没结束就取消这次登录", () => {
    const onClose = vi.fn();
    render(<ForgeDeviceFlowDialog start={START} onDone={() => {}} onClose={onClose} />);
    fireEvent.click(screen.getByTestId("forge-device-cancel"));
    expect(mocks.cancelDeviceFlow).toHaveBeenCalledWith("flow-1");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows 已复制 after copying and reverts to 复制 after 2s", async () => {
    vi.useFakeTimers();
    render(<ForgeDeviceFlowDialog start={START} onDone={() => {}} onClose={() => {}} />);
    const copy = screen.getByTestId("forge-device-copy");
    expect(copy.textContent).toContain("复制");
    await act(async () => {
      fireEvent.click(copy);
    });
    expect(mocks.copyText).toHaveBeenCalledWith("ABCD-1234");
    expect(copy.textContent).toContain("已复制");
    act(() => {
      vi.advanceTimersByTime(1_999);
    });
    expect(copy.textContent).toContain("已复制");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(copy.textContent).not.toContain("已复制");
    expect(copy.textContent).toContain("复制");
  });
});

describe("ForgeQuickConnect", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("busy spinner matches the 14px idle icon", async () => {
    render(
      <ForgeQuickConnect platform="github" host="https://github.com" onConnected={() => {}} />,
    );
    const button = screen.getByTestId("forge-device-start");
    expect(button.querySelector("svg")?.getAttribute("width")).toBe("14");
    await act(async () => {
      fireEvent.click(button);
    });
    const spinner = button.querySelector("svg.animate-spin");
    expect(spinner).toBeTruthy();
    expect(spinner?.getAttribute("width")).toBe("14");
  });

  it("GitHub Enterprise Server 也能从 gh 导入，勾了跟随就把它带给宿主", async () => {
    const onConnected = vi.fn();
    render(
      <ForgeQuickConnect
        platform="github"
        host="ghe.corp.example"
        allowInsecureHttp
        onConnected={onConnected}
      />,
    );
    expect(screen.queryByTestId("forge-device-start")).toBeNull();
    fireEvent.click(screen.getByTestId("forge-gh-reference"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("forge-gh-import"));
    });
    expect(mocks.importFromGh).toHaveBeenLastCalledWith({
      host: "ghe.corp.example",
      allowInsecureHttp: true,
      reference: true,
    });
    expect(onConnected).toHaveBeenCalledTimes(1);
  });

  it("GitLab 从 glab 导入；glab 是浏览器登录的就当场给「打开创建令牌页」", async () => {
    mocks.importFromGlab.mockResolvedValueOnce({
      key: "gitActions.error.FORGE_GLAB_TOKEN_EXPIRING",
    });
    render(
      <ForgeQuickConnect platform="gitlab" host="gitlab.corp.example" onConnected={() => {}} />,
    );
    expect(screen.queryByTestId("forge-gh-reference")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByTestId("forge-glab-import"));
    });
    expect(mocks.importFromGlab).toHaveBeenLastCalledWith({
      host: "gitlab.corp.example",
      allowInsecureHttp: false,
    });
    expect(screen.getByTestId("forge-import-error")).toBeTruthy();
    const fallback = screen.getByTestId("forge-import-fallback");
    expect(fallback.getAttribute("data-fallback")).toBe("token");
    mocks.openUrl.mockClear();
    fireEvent.click(fallback);
    expect(mocks.openUrl).toHaveBeenCalledTimes(1);
    expect(mocks.openUrl).toHaveBeenCalledWith(
      expect.stringContaining("https://gitlab.corp.example/"),
    );
  });

  it("github.com 的 gh 是短期令牌：退路是设备码登录", async () => {
    mocks.importFromGh.mockResolvedValueOnce({ key: "gitActions.error.FORGE_GH_TOKEN_EXPIRING" });
    render(<ForgeQuickConnect platform="github" host="github.com" onConnected={() => {}} />);
    await act(async () => {
      fireEvent.click(screen.getByTestId("forge-gh-import"));
    });
    const fallback = screen.getByTestId("forge-import-fallback");
    expect(fallback.getAttribute("data-fallback")).toBe("device");
    mocks.startDeviceFlow.mockClear();
    await act(async () => {
      fireEvent.click(fallback);
    });
    expect(mocks.startDeviceFlow).toHaveBeenCalledWith("github", "github.com");
    expect(screen.queryByTestId("forge-import-error")).toBeNull();
  });

  it("嵌在向导里：github.com 不重复放导入和设备码，别的服务器仍有导入", () => {
    const { unmount } = render(
      <ForgeQuickConnect platform="github" host="github.com" inWizard onConnected={() => {}} />,
    );
    expect(screen.queryByTestId("forge-gh-import")).toBeNull();
    expect(screen.queryByTestId("forge-device-start")).toBeNull();
    expect(screen.getByTestId("forge-token-page")).toBeTruthy();
    unmount();
    render(
      <ForgeQuickConnect platform="gitlab" host="gitlab.com" inWizard onConnected={() => {}} />,
    );
    expect(screen.getByTestId("forge-glab-import")).toBeTruthy();
  });

  it("Gitee 没有可导入的工具；地址没填好时导入按钮置灰", () => {
    const { unmount } = render(
      <ForgeQuickConnect platform="gitee" host="gitee.com" onConnected={() => {}} />,
    );
    expect(screen.queryByTestId("forge-gh-import")).toBeNull();
    expect(screen.queryByTestId("forge-glab-import")).toBeNull();
    unmount();
    render(<ForgeQuickConnect platform="gitlab" host="" onConnected={() => {}} />);
    expect((screen.getByTestId("forge-glab-import") as HTMLButtonElement).disabled).toBe(true);
  });
});
