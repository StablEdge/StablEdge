import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

const setThreadSafety = vi.hoisted(() => vi.fn());
const upsert = vi.hoisted(() => vi.fn());
const guarded = vi.hoisted(() => ({ ids: new Set<string>(), plugins: new Set<string>() }));
vi.mock("../../api/threadSafety", () => ({
  setThreadSafety,
  getThreadSafetySnapshot: vi.fn(),
  importThreadSafety: vi.fn(),
}));
vi.mock("../thread-safety/unrestrictedPlugins", () => ({
  useUnrestrictedPluginIds: () => guarded.ids,
  threadPluginIds: () => guarded.plugins,
}));
vi.mock("../../stores/chatStore", () => ({
  useChatStore: (selector: (s: unknown) => unknown) =>
    selector({ threads: [{ id: "t1", title: "周报" }] }),
}));
vi.mock("../system-reminders", () => ({
  useSystemReminderStore: { getState: () => ({ upsert }) },
}));

import { useThreadSafetyStore } from "../../stores/threadSafetyStore";
import { MobileSafetyBanner } from "./MobileSafetyBanner";

const relax = (minutes: number) =>
  act(() =>
    useThreadSafetyStore.setState({
      loaded: true,
      entries: {
        t1: {
          level: "auto_allow",
          source: "mobile",
          expires_at: Date.now() + minutes * 60_000,
          device_name: "iPhone",
        },
      },
    }),
  );

beforeEach(() => {
  useThreadSafetyStore.getState().reset();
  setThreadSafety.mockReset().mockResolvedValue({ level: "confirm" });
  upsert.mockReset();
  guarded.ids = new Set();
  guarded.plugins = new Set();
});

describe("MobileSafetyBanner", () => {
  it("只对 source=mobile 的条目显示，带剩余分钟数", () => {
    render(<MobileSafetyBanner />);
    expect(screen.queryByTestId("mobile-safety-banner")).toBeNull();
    relax(30);
    const banner = screen.getByTestId("mobile-safety-banner");
    expect(banner.textContent).toContain("channel.mobile.safety.banner");
    expect(screen.queryByTestId("mobile-safety-banner-guard")).toBeNull();
  });

  it("撤回调 thread_safety_set(confirm)，横幅等事件删行后消失", async () => {
    render(<MobileSafetyBanner />);
    relax(30);
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(setThreadSafety).toHaveBeenCalledWith("t1", "confirm"));
    expect(screen.getByTestId("mobile-safety-banner")).toBeInTheDocument();
    act(() => useThreadSafetyStore.setState({ entries: {} }));
    expect(screen.queryByTestId("mobile-safety-banner")).toBeNull();
  });

  it("撤回失败时提示写入失败文案（与桌面选档失败一致）", async () => {
    setThreadSafety.mockRejectedValueOnce(new Error("host down"));
    render(<MobileSafetyBanner />);
    relax(30);
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() =>
      expect(upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "thread-safety-revoke:t1",
          title: "channel.mobile.safety.writeFailed",
        }),
      ),
    );
  });

  it("对话接入了本电脑模式插件时显示附注", () => {
    guarded.ids = new Set(["p.u"]);
    guarded.plugins = new Set(["p.u"]);
    render(<MobileSafetyBanner />);
    relax(30);
    expect(screen.getByTestId("mobile-safety-banner-guard")).toBeInTheDocument();
  });

  it("已到期的条目不显示", () => {
    render(<MobileSafetyBanner />);
    relax(-1);
    expect(screen.queryByTestId("mobile-safety-banner")).toBeNull();
  });
});
