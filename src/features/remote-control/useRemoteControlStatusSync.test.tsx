import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getConfig: vi.fn(),
  hasSecret: vi.fn(),
  getInbound: vi.fn(),
  getStatus: vi.fn(),
  getPending: vi.fn(),
  focus: null as ((focused: boolean) => void) | null,
}));

vi.mock("../../api/channel", () => ({
  getChannelConfig: mocks.getConfig,
  hasChannelSecret: mocks.hasSecret,
  getAccountInboundStatus: mocks.getInbound,
  getConnectorStatus: mocks.getStatus,
  getPendingPeers: mocks.getPending,
}));
vi.mock("../../platform/windowFocus", () => ({
  subscribeWindowFocus: async (listener: (focused: boolean) => void) => {
    mocks.focus = listener;
    return () => {
      mocks.focus = null;
    };
  },
}));

import { RemoteControlNavBadge } from "./RemoteControlNavBadge";
import {
  REMOTE_CONTROL_BACKGROUND_POLL_MS,
  refreshRemoteControlStatus,
  useRemoteControlStatusStore,
} from "./remoteControlStatusStore";
import { CONNECTOR_STATUS_POLL_MS } from "./useConnectorStatus";
import {
  useRemoteControlPagePresence,
  useRemoteControlStatusSync,
} from "./useRemoteControlStatusSync";

const WECHAT = {
  provider: "wechat",
  account_id: "wx-a",
  enabled: true,
  model_key: "m",
  outbound_peer_allowlist: [],
};
const CONFIG = { enabled: true, accounts: [WECHAT] };
// 微信 token 被律销：卡片标「登录失效」，算进要处理。
const EXPIRED = [
  { provider: "wechat", account_id: "wx-a", error_code: "CHANNEL_PROVIDER_WECHAT_TOKEN_STALE" },
];

/** 侧栏那一行：常驻取数 + 角标，不挂远端控制页。 */
function Sidebar() {
  useRemoteControlStatusSync();
  return <RemoteControlNavBadge navId="remote-control" expanded />;
}

const flush = () => act(async () => {});
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

describe("远端控制账号状态的常驻取数与侧栏角标", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    useRemoteControlStatusStore.getState().reset();
    useRemoteControlStatusStore.setState({ pageViewers: 0 });
    mocks.getConfig.mockResolvedValue(CONFIG);
    mocks.hasSecret.mockResolvedValue(true);
    mocks.getInbound.mockResolvedValue([]);
    mocks.getStatus.mockResolvedValue(null);
    mocks.getPending.mockResolvedValue([]);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("不进远端控制页也会亮：有登录失效的渠道时显示一颗红色连接点，恢复后消失", async () => {
    mocks.getInbound.mockResolvedValue(EXPIRED);
    const { container } = render(<Sidebar />);
    await flush();
    // unslop 稿 11-07（Q392）：不再是带数字的角标，是和卡片图标角上同一颗 danger 点。
    const dot = container.querySelector("[data-connection-dot]") as HTMLElement;
    expect(dot).toHaveAttribute("data-connection-dot", "broken");
    expect(dot.className).toContain("bg-danger");
    expect(dot).toHaveAccessibleName("channel.nav.broken");
    expect(screen.queryByText("1")).toBeNull();

    // 重新扫码成功后宿主不再报这个码；改动后主动刷新一次，红点随之消失。
    mocks.getInbound.mockResolvedValue([]);
    await act(async () => {
      refreshRemoteControlStatus();
    });
    expect(container.querySelector("[data-connection-dot]")).toBeNull();
  });

  it("只有断开才亮：没选模型（未配完）、停用、总开关关着时都不亮", async () => {
    mocks.getConfig.mockResolvedValue({
      enabled: true,
      accounts: [{ ...WECHAT, model_key: undefined }],
    });
    const { container, unmount } = render(<Sidebar />);
    await flush();
    expect(container.querySelector("[data-connection-dot]")).toBeNull();
    unmount();

    useRemoteControlStatusStore.getState().reset();
    mocks.getConfig.mockResolvedValue({ enabled: false, accounts: [WECHAT] });
    mocks.getInbound.mockResolvedValue(EXPIRED);
    const paused = render(<Sidebar />);
    await flush();
    expect(paused.container.querySelector("[data-connection-dot]")).toBeNull();
  });

  it("收起侧栏时红点挂在行右上角，展开时在行尾", async () => {
    mocks.getInbound.mockResolvedValue(EXPIRED);
    useRemoteControlStatusStore.setState({ config: CONFIG as never });
    await act(async () => {
      await useRemoteControlStatusStore.getState().refreshAccountCodes();
    });
    const { container, rerender } = render(
      <RemoteControlNavBadge navId="remote-control" expanded={false} />,
    );
    expect(container.querySelector("[data-connection-dot]")?.className).toContain("absolute");
    rerender(<RemoteControlNavBadge navId="remote-control" expanded />);
    expect(container.querySelector("[data-connection-dot]")?.className).toContain("ml-auto");
  });

  it("只在「远端控制」这一行渲染", async () => {
    mocks.getInbound.mockResolvedValue(EXPIRED);
    useRemoteControlStatusStore.setState({ config: CONFIG as never });
    await act(async () => {
      await useRemoteControlStatusStore.getState().refreshAccountCodes();
    });
    const { container } = render(<RemoteControlNavBadge navId="chat" expanded />);
    expect(container.querySelector("[data-connection-dot]")).toBeNull();
  });

  it("启动取一次，之后不在页面时每 60 秒取一次", async () => {
    render(<Sidebar />);
    await flush();
    expect(mocks.getConfig).toHaveBeenCalledTimes(1);
    expect(mocks.getInbound).toHaveBeenCalledTimes(1);

    await advance(CONNECTOR_STATUS_POLL_MS);
    expect(mocks.getInbound).toHaveBeenCalledTimes(1);
    await advance(REMOTE_CONTROL_BACKGROUND_POLL_MS - CONNECTOR_STATUS_POLL_MS);
    expect(mocks.getConfig).toHaveBeenCalledTimes(2);
    expect(mocks.getInbound).toHaveBeenCalledTimes(2);
  });

  it("窗口失焦时暂停，重新获得焦点时立刻补一次", async () => {
    render(<Sidebar />);
    await flush();
    act(() => mocks.focus?.(false));
    await advance(REMOTE_CONTROL_BACKGROUND_POLL_MS * 3);
    expect(mocks.getInbound).toHaveBeenCalledTimes(1);

    await act(async () => mocks.focus?.(true));
    expect(mocks.getInbound).toHaveBeenCalledTimes(2);
  });

  it("页面和常驻取数不重复请求；页面开着时切 8 秒快档，离开后回到慢档", async () => {
    const sidebar = renderHook(() => useRemoteControlStatusSync());
    await flush();
    const page = renderHook(() => useRemoteControlPagePresence());
    await flush();
    // 页面挂载对一次账：每项各一次，不是两路各取一遍。
    expect(mocks.getConfig).toHaveBeenCalledTimes(2);
    expect(mocks.getInbound).toHaveBeenCalledTimes(2);

    await advance(CONNECTOR_STATUS_POLL_MS);
    expect(mocks.getInbound).toHaveBeenCalledTimes(3);
    expect(mocks.getStatus).toHaveBeenCalledTimes(3);
    // 快档只取变得快的几项，配置不跟着每 8 秒取。
    expect(mocks.getConfig).toHaveBeenCalledTimes(2);

    page.unmount();
    await flush();
    await advance(CONNECTOR_STATUS_POLL_MS * 2);
    expect(mocks.getInbound).toHaveBeenCalledTimes(3);
    sidebar.unmount();
  });

  it("同时撞上的刷新共用一次请求", async () => {
    let release: (value: unknown) => void = () => {};
    mocks.getInbound.mockImplementation(() => new Promise((resolve) => (release = resolve)));
    const store = useRemoteControlStatusStore.getState();
    const first = store.refreshAccountCodes();
    const second = store.refreshAccountCodes();
    expect(mocks.getInbound).toHaveBeenCalledTimes(1);
    release([]);
    await act(async () => {
      await Promise.all([first, second]);
    });
  });

  it("改动写进 store 之后，在飞的旧刷新不会把它盖回去", async () => {
    let release: (value: unknown) => void = () => {};
    mocks.getConfig.mockImplementation(() => new Promise((resolve) => (release = resolve)));
    const running = useRemoteControlStatusStore.getState().refresh();
    const saved = { enabled: false, accounts: [] };
    useRemoteControlStatusStore.getState().setConfig(saved as never);
    release(CONFIG);
    await act(async () => {
      await running;
    });
    expect(useRemoteControlStatusStore.getState().config).toBe(saved);
  });
});
