import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { buildWorkerHandshake } from "../plugin/sdk/worker";
import { installMockPlugin } from "../plugin/sdk/mock";
import type { PluginWorkspaceContext } from "../plugin/sdk/workspace";

describe("plugin SDK contract", () => {
  it("declares sorted business operations in the Worker handshake", () => {
    const handshake = buildWorkerHandshake(
      { plugin_id: "dev.test", plugin_version: "1.0.0", worker_id: "main" },
      {
        operations: {
          summarize: async () => null,
          analyze: async () => null,
        },
        runtimeVersion: "test-runtime",
      },
    );

    expect(handshake.methods).toEqual(["analyze", "summarize"]);
    expect(handshake.methods).not.toContain("worker.invoke");
  });

  it("keeps first-party Worker handshakes free of lifecycle RPC methods", () => {
    const workerSources = [
      "plugin/templates/workspace-basic/payload/worker/main.mjs",
      "plugin/templates/worker-basic/payload/worker/main.mjs",
      "plugin/examples/worker-ocr/payload/worker/ocr.mjs",
      "plugin/examples/global-ocr-worker/worker.py",
      "plugin/com.stabledge.index-tts/payload/worker/main.mjs",
      "plugin/com.stabledge.fun-asr/payload/worker/main.mjs",
      "plugin/com.stabledge.qqdocs/payload/worker/main.mjs",
    ];

    for (const path of workerSources) {
      const source = readFileSync(resolve(path), "utf8");
      expect(source, path).not.toMatch(
        /methods["']?\s*:\s*\[[^\]]*worker\.(health|invoke|shutdown)/s,
      );
    }
  });

  it("keeps ready identity and services.invoke available in the mock", async () => {
    vi.stubGlobal("navigator", { language: "zh-CN" });
    vi.stubGlobal("window", {});
    const user: NonNullable<PluginWorkspaceContext["user"]> = {
      user_id: "user-1",
      tenant_id: "tenant-1",
      device_id: "device-1",
    };
    const serviceCalls: unknown[][] = [];
    const api = installMockPlugin({
      context: { user },
      onServiceInvoke: (serviceId, method, params) => {
        serviceCalls.push([serviceId, method, params]);
        return { ok: true };
      },
    });

    await expect(api.ready()).resolves.toMatchObject({ user });
    await expect(api.services.invoke("host.test", "ping", { value: 1 })).resolves.toEqual({
      ok: true,
    });
    expect(serviceCalls).toEqual([["host.test", "ping", { value: 1 }]]);
  });

  it("exposes reserved window and profile APIs in the mock", async () => {
    vi.stubGlobal("navigator", { language: "zh-CN" });
    vi.stubGlobal("window", {});
    const statuses: string[][] = [];
    const api = installMockPlugin({
      onProfileStatus: (itemId, text) => {
        statuses.push([itemId, text]);
      },
    });
    const events: string[] = [];
    api.window?.on("opened", (payload) => events.push(`opened:${payload.window_id}`));
    api.window?.on("closed", (payload) =>
      events.push(`closed:${payload.window_id}:${payload.reason}`),
    );

    const opened = await api.window?.open("mini");
    expect(opened?.window_handle).toBeTruthy();
    await expect(api.window?.open("mini")).resolves.toEqual(opened);
    await api.window?.close(opened?.window_handle);
    await expect(api.window?.capabilities()).resolves.toMatchObject({ chrome: "app" });
    await api.profile?.setStatus("status", "online");

    expect(events).toEqual(["opened:mini", "closed:mini:plugin"]);
    expect(statuses).toEqual([["status", "online"]]);
    await expect(api.window?.focus("missing-handle")).rejects.toThrow();
  });

  it("gates mock setPosition / displays behind ui.window.position", async () => {
    vi.stubGlobal("navigator", { language: "zh-CN" });
    vi.stubGlobal("window", {});
    const denied = installMockPlugin({});
    await expect(denied.window?.displays()).rejects.toThrow(/ui\.window\.position/);
    await expect(denied.window?.setPosition({ x: 0, y: 0, display: 0 })).rejects.toThrow();

    vi.stubGlobal("window", {});
    const moves: unknown[] = [];
    const api = installMockPlugin({
      windowCapabilities: { position: true },
      onWindowPosition: (position) => {
        moves.push(position);
      },
    });
    const displays = await api.window?.displays();
    expect(displays).toEqual([{ index: 0, width: 1920, height: 1040, primary: true }]);
    await expect(api.window?.setPosition({ x: 16, y: 16, display: 0 })).resolves.toBeNull();
    await expect(api.window?.setPosition({ x: 0, y: 0, display: 3 })).rejects.toThrow();
    expect(moves).toEqual([{ x: 16, y: 16, display: 0 }]);
  });
});
