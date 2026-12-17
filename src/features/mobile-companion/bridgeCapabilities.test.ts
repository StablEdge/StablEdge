import { beforeEach, describe, expect, it, vi } from "vitest";

const skills = vi.hoisted(() => ({
  list: [] as Array<{ name: string; description: string; enabled: boolean }>,
}));
const threads = vi.hoisted(() => new Set<string>());
const listWorkerPolicyGrants = vi.hoisted(() => vi.fn());
vi.mock("../../platform/pluginWorkers", () => ({ listWorkerPolicyGrants }));
vi.mock("../../platform/sidecar", () => ({ sidecarFetch: vi.fn() }));

vi.mock("../../components/Chat/chatHelpers", () => ({
  fetchSkillList: async () => skills.list,
}));
vi.mock("./bridgeView", () => ({
  findThread: (id: string) => (threads.has(id) ? { id } : undefined),
}));

import { usePluginActivationStore } from "../plugin-workspace/pluginActivationStore";
import { useThreadSafetyStore } from "../../stores/threadSafetyStore";
import type { MobileAck } from "../../api/mobile";
import {
  applyPluginSwitches,
  handleCapabilities,
  handlePluginToggle,
  skillsIn,
} from "./bridgeCapabilities";

const bodyOf = (ack: MobileAck): any => (ack as { body?: unknown }).body;

const plugin = (pluginId: string, name: string) => ({
  pluginId,
  pluginName: name,
  pluginDisplayName: null,
  i18n: null,
  hasIcon: false,
});

beforeEach(() => {
  skills.list = [
    { name: "pptx", description: "做  PPT\n演示文稿", enabled: true },
    { name: "deep-research", description: "调研", enabled: true },
  ];
  threads.clear();
  threads.add("t1");
  usePluginActivationStore.setState({
    catalog: [plugin("p.a", "A"), plugin("p.r", "R")],
    modes: { "p.r": "resident" },
    activatedByThread: {},
  });
});

describe("capabilities.list", () => {
  it("lists skills and plugins with per-conversation state and an etag", async () => {
    const ack = await handleCapabilities({ conversation_id: "t1" });
    expect(ack.ok).toBe(true);
    const body = bodyOf(ack);
    expect(body.items.skills[0]).toEqual({ name: "pptx", detail: "做 PPT 演示文稿" });
    expect(body.items.plugins).toEqual([
      { id: "p.a", name: "A", resident: false, enabled: false },
      { id: "p.r", name: "R", resident: true, enabled: true },
    ]);
    const again = await handleCapabilities({ conversation_id: "t1", etag: body.etag });
    expect(bodyOf(again)).toEqual({ not_modified: true, etag: body.etag });
  });

  it("works without a conversation and rejects unknown ones", async () => {
    expect((await handleCapabilities({})).ok).toBe(true);
    expect((await handleCapabilities({ conversation_id: "nope" })).ok).toBe(false);
  });
});

describe("plugin.toggle", () => {
  it("turns an on-demand plugin on and off for the conversation", async () => {
    const on = await handlePluginToggle({ conversation_id: "t1", id: "p.a", on: true });
    expect(on.ok).toBe(true);
    expect(bodyOf(on).plugins[0].enabled).toBe(true);
    // 已经是这个状态：不再翻转。
    await handlePluginToggle({ conversation_id: "t1", id: "p.a", on: true });
    expect(usePluginActivationStore.getState().activatedByThread.t1).toEqual(["p.a"]);
    const off = await handlePluginToggle({ conversation_id: "t1", id: "p.a", on: false });
    expect(bodyOf(off).plugins[0].enabled).toBe(false);
  });

  it("refuses resident, unknown plugins and bad bodies", async () => {
    const toggle = async (body: Record<string, unknown>) => (await handlePluginToggle(body)).ok;
    expect(await toggle({ conversation_id: "t1", id: "p.r", on: false })).toBe(false);
    expect(await toggle({ conversation_id: "t1", id: "p.x", on: true })).toBe(false);
    expect(await toggle({ conversation_id: "t1", id: "p.a" })).toBe(false);
    expect(await toggle({ conversation_id: "zz", id: "p.a", on: true })).toBe(false);
  });

  it("手机放宽期间的本电脑模式拦截在宿主，桥照常点亮（契约 §7.8.2 第 2 层）", async () => {
    useThreadSafetyStore.setState({
      entries: {
        t1: {
          level: "auto_allow",
          source: "mobile",
          expires_at: Date.now() + 60_000,
          device_name: "iPhone",
        },
      },
    });
    expect((await handlePluginToggle({ conversation_id: "t1", id: "p.a", on: true })).ok).toBe(
      true,
    );
    expect(listWorkerPolicyGrants).not.toHaveBeenCalled();
    useThreadSafetyStore.getState().reset();
  });

  it("applies a new conversation's switches and skips what it cannot change", () => {
    applyPluginSwitches("t9", [
      { id: "p.a", on: true },
      { id: "p.r", on: false },
      { id: "p.x", on: true },
      { id: "p.a" },
      "junk",
    ]);
    expect(usePluginActivationStore.getState().activatedByThread.t9).toEqual(["p.a"]);
    applyPluginSwitches("t9", null);
    applyPluginSwitches("t9", [{ id: "p.a", on: false }]);
    expect(usePluginActivationStore.getState().activatedByThread.t9 ?? []).toEqual([]);
  });
});

describe("skillsIn", () => {
  it("takes #names and picked skills the desktop knows, deduplicated", async () => {
    const text = "用 #pptx 做，#pptx 再 #nope 和a#deep-research";
    expect(await skillsIn(text, ["deep-research", 3])).toEqual(["deep-research", "pptx"]);
    expect(await skillsIn("没有技能")).toEqual([]);
  });
});
