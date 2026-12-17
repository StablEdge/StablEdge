import { render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  PLUGIN_WORKSPACE_EVENT,
  PLUGIN_WORKSPACE_METHOD,
} from "../../../generated/pluginWorkspaceProtocol";
import { replayPluginWorkerLifecycle } from "../../../platform/pluginWorkers";
import { PLUGIN_SURFACE_KIND } from "./pluginSurfaceConstants";
import {
  A,
  attachFrame,
  echoHandler,
  host,
  type Instance,
  replyTo,
  resetRequestSequence,
  send,
} from "./pluginSurfaceHostTestUtils";

vi.mock("../../../stores/themeStore", () => ({
  selectIsDark: () => false,
  useThemeStore: (selector: (state: unknown) => unknown) => selector({}),
}));
// 让补发走到（被 mock 的）宿主命令；isTauriRuntime 为真时跨窗口消息会订阅真实宿主事件，测试环境没有，
// 这里换成空实现。
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  isTauriRuntime: () => true,
}));
vi.mock("./surfaceMessagingRuntime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./surfaceMessagingRuntime")>()),
  retainPluginSurfaceMessaging: () => () => undefined,
}));
vi.mock("../../../platform/pluginWorkers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/pluginWorkers")>()),
  replayPluginWorkerLifecycle: vi.fn(),
}));

const QUARANTINED = {
  worker_id: "ocr",
  state: "quarantined",
  error_code: "PLUGIN_WORKER_QUARANTINED",
};
const WINDOW: Instance = {
  id: "instance-window",
  nonce: "nonce-window",
  kind: PLUGIN_SURFACE_KIND.WINDOW,
};

function lifecycleEvents(posted: Array<Record<string, unknown>>) {
  return posted.filter(
    (message) => message.event === PLUGIN_WORKSPACE_EVENT.WORKER_LIFECYCLE_CHANGED,
  );
}

describe("PluginSurfaceHost worker lifecycle replay", () => {
  beforeEach(() => {
    resetRequestSequence();
    vi.mocked(replayPluginWorkerLifecycle).mockReset();
    vi.mocked(replayPluginWorkerLifecycle).mockResolvedValue([QUARANTINED]);
  });

  it.each<[string, Instance]>([
    ["a newly opened panel", A],
    ["a newly opened plugin window", WINDOW],
  ])("%s receives an already quarantined worker after bridge.ready", async (_, instance) => {
    const view = render(host(instance, echoHandler));
    const frame = attachFrame(view.container, instance.id);
    expect(replayPluginWorkerLifecycle).not.toHaveBeenCalled();

    const ready = await send(frame.contentWindow, instance, PLUGIN_WORKSPACE_METHOD.BRIDGE_READY);
    await replyTo(frame.posted, ready);
    await waitFor(() => expect(lifecycleEvents(frame.posted)).toHaveLength(1));

    expect(replayPluginWorkerLifecycle).toHaveBeenCalledWith(instance.id);
    expect(lifecycleEvents(frame.posted)[0]).toMatchObject({
      instance_id: instance.id,
      payload: QUARANTINED,
    });
    // 补发排在 bridge.ready 应答之后。
    const replyIndex = frame.posted.findIndex((message) => message.request_id === ready);
    const eventIndex = frame.posted.findIndex(
      (message) => message.event === PLUGIN_WORKSPACE_EVENT.WORKER_LIFECYCLE_CHANGED,
    );
    expect(eventIndex).toBeGreaterThan(replyIndex);
  });

  it("replays only to the instance that became ready", async () => {
    const view = render(
      <div>
        {host(A, echoHandler)}
        {host(WINDOW, echoHandler)}
      </div>,
    );
    const a = attachFrame(view.container, A.id);
    const other = attachFrame(view.container, WINDOW.id);
    const ready = await send(a.contentWindow, A, PLUGIN_WORKSPACE_METHOD.BRIDGE_READY);
    await replyTo(a.posted, ready);
    await waitFor(() => expect(lifecycleEvents(a.posted)).toHaveLength(1));
    expect(replayPluginWorkerLifecycle).toHaveBeenCalledTimes(1);
    expect(other.posted).toHaveLength(0);
  });
});
