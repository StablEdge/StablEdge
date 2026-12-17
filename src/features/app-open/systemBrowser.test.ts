// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", () => ({ invokeCmd }));
vi.mock("../../platform/log", () => ({ logger: { warn: vi.fn() } }));

import { CMD } from "../../platform/commands";
import {
  __resetSystemBrowserForTests,
  refreshSystemBrowser,
  useSystemBrowserStore,
  SYSTEM_BROWSER_CACHE_TTL_MS,
} from "./systemBrowser";

const EDGE = { id: "msedge", name: "Microsoft Edge", icon: "data:image/png;base64,AA" };

beforeEach(() => {
  __resetSystemBrowserForTests();
  invokeCmd.mockReset();
  useSystemBrowserStore.setState({ browser: null, fetchedAt: 0 });
});

describe("systemBrowser 缓存", () => {
  it("首次回源，TTL 内重复调用不再请求", async () => {
    invokeCmd.mockResolvedValue(EDGE);
    refreshSystemBrowser();
    await vi.waitFor(() => expect(useSystemBrowserStore.getState().browser).toEqual(EDGE));
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_DEFAULT_BROWSER);
    expect(invokeCmd).toHaveBeenCalledTimes(1);

    refreshSystemBrowser();
    expect(invokeCmd).toHaveBeenCalledTimes(1);
  });

  it("缓存期内不请求，过期才再回源", async () => {
    invokeCmd.mockResolvedValue(EDGE);
    useSystemBrowserStore.setState({ browser: EDGE, fetchedAt: Date.now() });
    refreshSystemBrowser();
    expect(invokeCmd).not.toHaveBeenCalled();

    useSystemBrowserStore.setState({
      fetchedAt: Date.now() - SYSTEM_BROWSER_CACHE_TTL_MS - 1,
    });
    await vi.waitFor(() => {
      refreshSystemBrowser();
      expect(invokeCmd).toHaveBeenCalledTimes(1);
    });
  });

  it("查询失败保留旧值，菜单退回上次拿到的图标而不是清空", async () => {
    invokeCmd.mockRejectedValue(new Error("boom"));
    useSystemBrowserStore.setState({ browser: EDGE, fetchedAt: 0 });
    refreshSystemBrowser(true);
    await vi.waitFor(() => expect(invokeCmd).toHaveBeenCalled());
    expect(useSystemBrowserStore.getState().browser).toEqual(EDGE);
  });
});
