import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import type { AppOpenRequestPayload } from "../../platform/listen";
import { usePluginFileOpenStore } from "./pluginFileOpenStore";
import { OPEN_REQUEST_KIND_PLUGIN, usePluginFileOpen } from "./usePluginFileOpen";

const invoke = vi.hoisted(() => vi.fn());
const openListeners = vi.hoisted(() => [] as Array<(request: AppOpenRequestPayload) => void>);

vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCommand: invoke,
}));
vi.mock("../../platform/listen", () => ({
  listenAppOpenRequestedInWindow: vi.fn((handler: (request: AppOpenRequestPayload) => void) => {
    openListeners.push(handler);
    return Promise.resolve(() => undefined);
  }),
}));

const THEME_REQUEST: AppOpenRequestPayload = { kind: "theme", path: "C:\\night.sdt" };

const takeCalls = () => invoke.mock.calls.filter(([cmd]) => cmd === CMD.APP_TAKE_OPEN_REQUESTS);

describe("usePluginFileOpen（app_open_requested 泛化后 .seplugin 链路不变）", () => {
  beforeEach(() => {
    invoke.mockReset();
    openListeners.length = 0;
  });
  afterEach(() => usePluginFileOpenStore.setState({ queue: [] }));

  it("挂载时只按 plugin 类取请求，并把请求映射成路径入队", async () => {
    invoke.mockResolvedValue([{ kind: OPEN_REQUEST_KIND_PLUGIN, path: "C:\\a.seplugin" }]);
    renderHook(() => usePluginFileOpen());

    await waitFor(() =>
      expect(usePluginFileOpenStore.getState().queue).toEqual(["C:\\a.seplugin"]),
    );
    expect(takeCalls()).toEqual([[CMD.APP_TAKE_OPEN_REQUESTS, { kind: OPEN_REQUEST_KIND_PLUGIN }]]);
  });

  it("收到插件包打开请求时再取，主题包请求不触发", async () => {
    invoke.mockResolvedValue([]);
    renderHook(() => usePluginFileOpen());
    await waitFor(() => expect(openListeners).toHaveLength(1));
    await waitFor(() => expect(takeCalls()).toHaveLength(1));

    openListeners[0](THEME_REQUEST);
    expect(takeCalls()).toHaveLength(1);

    invoke.mockResolvedValue([{ kind: OPEN_REQUEST_KIND_PLUGIN, path: "C:\\b.seplugin" }]);
    openListeners[0]({ kind: OPEN_REQUEST_KIND_PLUGIN, path: "C:\\b.seplugin" });
    await waitFor(() =>
      expect(usePluginFileOpenStore.getState().queue).toEqual(["C:\\b.seplugin"]),
    );
    expect(takeCalls()).toHaveLength(2);
  });

  it("宿主调用失败时只记日志，队列保持为空", async () => {
    invoke.mockRejectedValue(new Error("boom"));
    renderHook(() => usePluginFileOpen());
    await waitFor(() => expect(takeCalls()).toHaveLength(1));
    expect(usePluginFileOpenStore.getState().queue).toEqual([]);
  });
});
