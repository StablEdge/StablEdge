/**
 * `PluginSurfaceHost` 的超限请求、崩溃占位与网关外 URL 用例：本 frame 的超限请求回
 * PAYLOAD_TOO_LARGE、身份对不上的超限请求静默丢弃；窗口表面崩溃显示占位而工作区窗格保留；
 * 不在插件 UI 网关下的 URL 不嵌入。夹具见 `pluginSurfaceHostTestUtils.tsx`。
 */
import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../../generated/pluginWorkspaceProtocol";
import { MAX_PLUGIN_BRIDGE_MESSAGE_BYTES } from "../bridgeConstants";
import { PLUGIN_SURFACE_KIND } from "./pluginSurfaceConstants";
import { PluginSurfaceHost } from "./PluginSurfaceHost";
import {
  A,
  attachFrame,
  B,
  echoHandler,
  host,
  type Instance,
  PLUGIN,
  replyTo,
  resetRequestSequence,
  send,
  VERSION,
} from "./pluginSurfaceHostTestUtils";

vi.mock("../../../stores/themeStore", () => ({
  selectIsDark: () => false,
  useThemeStore: (selector: (state: unknown) => unknown) => selector({}),
}));

describe("PluginSurfaceHost", () => {
  beforeEach(() => {
    resetRequestSequence();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("answers an oversized request from its own frame with PAYLOAD_TOO_LARGE", async () => {
    const handler = vi.fn(echoHandler);
    const view = render(host(A, handler));
    const a = attachFrame(view.container, A.id);
    const id = await send(a.contentWindow, A, PLUGIN_WORKSPACE_METHOD.STORAGE_SET, {
      value: "x".repeat(MAX_PLUGIN_BRIDGE_MESSAGE_BYTES),
    });
    const reply = (await replyTo(a.posted, id)) as {
      ok: boolean;
      error?: { code: string; message: string };
    };
    expect(reply.ok).toBe(false);
    expect(reply.error?.code).toBe(PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PAYLOAD_TOO_LARGE);
    expect(reply.error?.message).toContain(String(MAX_PLUGIN_BRIDGE_MESSAGE_BYTES));
    expect(handler).not.toHaveBeenCalled();

    // 超限报文同样过闸门：重复 request_id 回闸门的错误。
    await send(
      a.contentWindow,
      A,
      PLUGIN_WORKSPACE_METHOD.STORAGE_SET,
      { value: "x".repeat(MAX_PLUGIN_BRIDGE_MESSAGE_BYTES) },
      { request_id: id },
    );
    await waitFor(() => {
      const replies = a.posted.filter((message) => message.request_id === id);
      expect(replies).toHaveLength(2);
      expect(replies[1]).toMatchObject({
        ok: false,
        error: expect.objectContaining({
          code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
        }),
      });
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it("silently drops oversized requests whose identity does not match", async () => {
    const handler = vi.fn(echoHandler);
    const view = render(host(A, handler));
    const a = attachFrame(view.container, A.id);
    const big = { value: "x".repeat(MAX_PLUGIN_BRIDGE_MESSAGE_BYTES) };
    const method = PLUGIN_WORKSPACE_METHOD.STORAGE_SET;
    const sent = [
      await send(a.contentWindow, A, method, big, { nonce: "forged" }),
      await send(a.contentWindow, A, method, big, { instance_id: B.id }),
      await send(a.contentWindow, A, method, big, { protocol_version: "0.0" }),
      await send(a.contentWindow, A, method, big, { request_id: "short" }),
      await send({}, A, method, big),
    ];
    // 之后一条正常请求得到应答，说明前面几条确已处理完且被丢弃。
    const ok = await send(a.contentWindow, A, PLUGIN_WORKSPACE_METHOD.BRIDGE_READY);
    expect((await replyTo(a.posted, ok)).ok).toBe(true);
    expect(a.posted.filter((message) => message.request_id !== ok)).toHaveLength(0);
    expect(sent).toHaveLength(5);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("shows the crash placeholder for window surfaces but keeps workspace panes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onCrash = vi.fn();
    const windowInstance: Instance = { ...A, kind: PLUGIN_SURFACE_KIND.WINDOW };
    const view = render(
      <div>
        {host(windowInstance, echoHandler, { onCrash })}
        {host(B, echoHandler)}
      </div>,
    );
    const a = attachFrame(view.container, A.id);
    const b = attachFrame(view.container, B.id);
    await send(a.contentWindow, windowInstance, PLUGIN_WORKSPACE_METHOD.UI_REPORT_CRASH, {
      message: "boom",
    });
    await send(b.contentWindow, B, PLUGIN_WORKSPACE_METHOD.UI_REPORT_CRASH, { message: "boom" });
    await waitFor(() =>
      expect(
        view.container.querySelector(`[data-plugin-surface-crashed="${A.id}"]`),
      ).not.toBeNull(),
    );
    expect(onCrash).toHaveBeenCalledWith("boom");
    expect(
      view.container.querySelector(`iframe[data-plugin-surface-instance="${B.id}"]`),
    ).not.toBeNull();
  });

  it("refuses to frame a URL outside the plugin UI gateway", () => {
    const view = render(
      <PluginSurfaceHost
        pluginId={PLUGIN}
        workspaceId="main"
        instanceId="instance-x"
        surfaceKind={PLUGIN_SURFACE_KIND.PAGE}
        nonce="n"
        url="https://example.com/secure/plugin-ui/t/index.html"
        bridgeVersion={VERSION}
        title="x"
        handler={echoHandler}
      />,
    );
    expect(view.container.querySelector("iframe")).toBeNull();
    expect(
      view.container.querySelector('[data-plugin-surface-crashed="instance-x"]'),
    ).not.toBeNull();
  });
});
