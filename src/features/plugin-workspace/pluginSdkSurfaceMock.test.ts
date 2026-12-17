import { afterEach, describe, expect, it, vi } from "vitest";

import { emitMockSurfaceMessage, installMockPlugin } from "../../../plugin/sdk/mock";
import {
  MOCK_SURFACE_MESSAGE_MAX_BYTES,
  MOCK_SURFACE_MESSAGES_PER_WINDOW,
} from "../../../plugin/sdk/mockSurface";

afterEach(() => {
  vi.unstubAllGlobals();
});

function install(options: Parameters<typeof installMockPlugin>[0] = {}) {
  vi.stubGlobal("navigator", { language: "zh-CN" });
  vi.stubGlobal("window", {});
  return installMockPlugin(options);
}

describe("plugin SDK mock: surface messaging (W4)", () => {
  it("forwards valid messages with a host-filled sender and does not echo to itself", async () => {
    const posted: unknown[] = [];
    const api = install({
      surfaceKind: "window",
      surfaceWindowHandle: "mock-window-1",
      onSurfacePost: (target, data, from, options) => {
        posted.push({ target, data, from, options });
      },
    });
    const received: unknown[] = [];
    api.surface?.onMessage((message) => received.push(message));
    await expect(api.surface?.postMessage("workspace", { n: 1 })).resolves.toEqual({});
    expect(posted).toEqual([
      {
        target: "workspace",
        data: { n: 1 },
        from: { surface_kind: "window", window_handle: "mock-window-1" },
        options: {},
      },
    ]);
    expect(received).toEqual([]);

    await emitMockSurfaceMessage(api, { from: { surface_kind: "workspace" }, data: "pong" });
    expect(received).toEqual([{ from: { surface_kind: "workspace" }, data: "pong" }]);
  });

  it("applies host validation rules", async () => {
    let clock = 0;
    const api = install({ now: () => clock });
    const surface = api.surface!;
    await expect(
      surface.postMessage("all", 1, { window_handle: "mock-window-1" }),
    ).rejects.toMatchObject({ code: "PLUGIN_SURFACE_MESSAGE_INVALID" });
    await expect(
      surface.postMessage("all", "a".repeat(MOCK_SURFACE_MESSAGE_MAX_BYTES - 1)),
    ).rejects.toMatchObject({ code: "PLUGIN_SURFACE_MESSAGE_TOO_LARGE" });
    await expect(
      surface.postMessage("all", { when: new Date() } as unknown as null),
    ).rejects.toMatchObject({ code: "PLUGIN_SURFACE_MESSAGE_INVALID" });
    for (let index = 0; index < MOCK_SURFACE_MESSAGES_PER_WINDOW; index += 1) {
      await surface.postMessage("all", index);
    }
    await expect(surface.postMessage("all", 0)).rejects.toMatchObject({
      code: "PLUGIN_SURFACE_MESSAGE_RATE_LIMITED",
      retryable: true,
    });
    clock += 1_000;
    await expect(surface.postMessage("all", 0)).resolves.toEqual({});
  });
});
