import { afterEach, describe, expect, it, vi } from "vitest";

import { installMockPlugin } from "../../../plugin/sdk/mock";
import {
  MOCK_AGENT_LITE_RUN_EVENT,
  MOCK_CURRENT_THREAD_ID,
} from "../../../plugin/sdk/mockAgentLite";
import type { PluginAgentLiteRunEvent } from "../../../plugin/sdk/workspace";

const DECIMAL_STRING = /^-?\d+(\.\d+)?$/;
const PERIOD = /^\d{4}-\d{2}$/;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function install(options: Parameters<typeof installMockPlugin>[0] = {}) {
  vi.stubGlobal("navigator", { language: "zh-CN" });
  vi.stubGlobal("window", {});
  return installMockPlugin(options);
}

function collectRuns(api: ReturnType<typeof install>): PluginAgentLiteRunEvent[] {
  const runs: PluginAgentLiteRunEvent[] = [];
  api.events.on(MOCK_AGENT_LITE_RUN_EVENT, (payload) => {
    runs.push(payload as PluginAgentLiteRunEvent);
  });
  return runs;
}

describe("plugin SDK mock: agent.lite (Q459)", () => {
  it("keeps agent.trigger and accepts the string shorthand on the current thread", async () => {
    vi.useFakeTimers();
    const api = install();
    await expect(api.agent.trigger("hi")).resolves.toMatchObject({
      thread_id: MOCK_CURRENT_THREAD_ID,
      sent: true,
    });
    const runs = collectRuns(api);
    const sent = await api.agent.lite!.send("hello");
    expect(sent).toMatchObject({ thread_id: MOCK_CURRENT_THREAD_ID, queued: false });
    expect(runs).toEqual([]);
    await vi.runAllTimersAsync();
    expect(runs.map((run) => run.phase)).toEqual(["started", "delta", "completed"]);
    expect(runs.at(-1)).toMatchObject({ run_id: sent.run_id, text: "hello" });
  });

  it("creates new threads, pages messages and stops a pending run", async () => {
    vi.useFakeTimers();
    const api = install({ onAgentLiteSend: () => "reply" });
    const lite = api.agent.lite!;
    const runs = collectRuns(api);
    const first = await lite.send({ message: "one", thread: { kind: "new", title: "T" } });
    await vi.runAllTimersAsync();
    const { threads } = await lite.threads.list();
    expect(threads).toEqual([
      expect.objectContaining({ thread_id: first.thread_id, title: "T", project_id: null }),
    ]);
    expect(typeof threads[0].updated_at).toBe("number");

    const page = await lite.threads.get(first.thread_id, { limit: 1 });
    expect(page).toMatchObject({
      messages: [{ role: "assistant", text: "reply" }],
      has_more: true,
    });
    const older = await lite.threads.get(first.thread_id, { before: page.messages[0].id });
    expect(older).toMatchObject({ messages: [{ role: "user", text: "one" }], has_more: false });
    expect(typeof older.messages[0].created_at).toBe("number");

    const sameThread = { kind: "id", thread_id: first.thread_id } as const;
    const second = await lite.send({ message: "two", thread: sameThread });
    await expect(lite.stop(first.thread_id)).resolves.toEqual({ stopped: true });
    await vi.runAllTimersAsync();
    expect(runs.at(-1)).toMatchObject({ run_id: second.run_id, phase: "stopped" });
    await expect(lite.stop(first.thread_id)).resolves.toEqual({ stopped: false });
  });

  it("returns host error codes for unknown threads, projects and models", async () => {
    const lite = install().agent.lite!;
    const missing = { kind: "id", thread_id: "missing" } as const;
    await expect(lite.send({ message: "x", thread: missing })).rejects.toMatchObject({
      code: "PLUGIN_AGENT_LITE_THREAD_NOT_FOUND",
    });
    await expect(
      lite.send({ message: "x", thread: { kind: "new", project_id: "missing" } }),
    ).rejects.toMatchObject({ code: "PLUGIN_AGENT_LITE_PROJECT_NOT_FOUND" });
    await expect(lite.send({ message: "x", model_key: "missing" })).rejects.toMatchObject({
      code: "PLUGIN_AGENT_LITE_MODEL_NOT_ALLOWED",
    });
    await expect(lite.threads.get("missing")).rejects.toMatchObject({
      code: "PLUGIN_WORKSPACE_PERMISSION_DENIED",
    });
    await expect(lite.models.list()).resolves.toMatchObject({ models: [{ is_default: true }] });
    await expect(lite.projects.list()).resolves.toMatchObject({
      projects: [{ name: expect.any(String) }],
    });
  });
});

describe("plugin SDK mock: account (Q459)", () => {
  it("returns ok results with decimal-string amounts and a YYYY-MM period", async () => {
    const account = install().account!;
    const balance = await account.balance.get();
    expect(balance).toMatchObject({
      status: "ok",
      unit: "CNY",
      unlimited: false,
      block_reason: null,
    });
    expect(balance.period).toMatch(PERIOD);
    for (const amount of [balance.budget, balance.used, balance.remaining]) {
      expect(amount).toMatch(DECIMAL_STRING);
    }
    const byModel = await account.usage.byModel();
    expect(byModel.status).toBe("ok");
    expect(byModel.items?.[0]?.amount).toMatch(DECIMAL_STRING);
    const usage = await account.usage.get();
    expect(usage).toMatchObject({ status: "ok", unit: "CNY", total_tokens: expect.any(Number) });
    expect(usage.used).toMatch(DECIMAL_STRING);
  });

  it("lets plugins simulate the unavailable shape", async () => {
    const unavailable = {
      status: "unavailable",
      period: null,
      unit: null,
      used: null,
      total_tokens: null,
    } as const;
    const account = install({ accountUsage: unavailable }).account!;
    await expect(account.usage.get()).resolves.toEqual(unavailable);
  });
});
