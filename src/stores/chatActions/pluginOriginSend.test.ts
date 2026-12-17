import { beforeEach, describe, expect, it } from "vitest";

import type { PluginOriginRef } from "../../entities/chat/pluginOrigin";
import { pluginOriginMetadata, pluginOriginWire } from "../../entities/chat/pluginOrigin";
import type {
  PendingCacheBoundary,
  SendMessageOptions,
  StoredPlan,
} from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import { useModelStore } from "../modelStore";
import { boundaryOf, firstPin, liteOptions, stagedModeDue, turnContext } from "./pluginOriginSend";

const THREAD = "thread-a";
const ORIGIN: PluginOriginRef = {
  pluginId: "demo.notes",
  instanceId: "inst-1",
  runId: "run-1",
  surfaceKind: "workspace",
};
const BOUNDARY: PendingCacheBoundary = {
  reason: "mode_switch",
  modeSignature: "agent:complex",
  usageSegmentId: "seg-2",
  baseCacheEpoch: 3,
};
const PLAN: StoredPlan = { plan_id: "p1", title: "t", summary: "", todos: [] };

/** 带满所有会被 sidecar 拒收字段的发送参数。 */
function loadedOptions(extra: Partial<SendMessageOptions> = {}): SendMessageOptions {
  return {
    threadId: THREAD,
    content: "hi",
    chatMode: "complex",
    resume: true,
    compactOnly: true,
    harnessResume: {
      schemaVersion: 1,
      planId: "plan-1",
      revision: 2,
      lifecycle: "active",
      resumable: true,
      interrupted: true,
      currentTodoIndex: 0,
    },
    systemOrigin: "subagent_results",
    planContext: PLAN,
    unattended: true,
    unattendedProfile: "full",
    scheduleRunId: "sched-1",
    team: { directMemberIds: ["m1"] },
    ...extra,
  };
}

describe("liteOptions", () => {
  it("没带插件来源时原样返回同一个对象", () => {
    const options = loadedOptions();
    expect(liteOptions(options)).toBe(options);
  });

  it("带插件来源时固定 Lite，并清掉 sidecar 拒收的全部字段", () => {
    const lite = liteOptions(loadedOptions({ pluginOrigin: ORIGIN }));
    expect(lite.chatMode).toBe("agent");
    expect(lite.resume).toBe(false);
    expect(lite.compactOnly).toBe(false);
    expect(lite.harnessResume).toBeUndefined();
    expect(lite.systemOrigin).toBeUndefined();
    expect(lite.unattended).toBeUndefined();
    expect(lite.unattendedProfile).toBeUndefined();
    expect(lite.scheduleRunId).toBeUndefined();
    expect(lite.team).toBeUndefined();
    expect(lite.planContext).toBeUndefined();
    expect(lite.pluginOrigin).toEqual(ORIGIN);
    expect(lite.content).toBe("hi");
  });

  it("带插件来源时清掉方案上下文，不替用户确认方案；没带来源时保留", () => {
    expect(liteOptions(loadedOptions({ pluginOrigin: ORIGIN })).planContext).toBeUndefined();
    expect(liteOptions(loadedOptions()).planContext).toEqual(PLAN);
  });
});

describe("firstPin", () => {
  beforeEach(() => {
    useModelStore.setState({
      selectedModelKey: "user-default",
      enableThinking: false,
      modelByThread: { "thread-pinned": "pinned-model" },
    });
  });

  it("普通发送：原样返回调用方传入的模型与思考开关", () => {
    expect(firstPin({}, THREAD, "plugin-model", true)).toEqual({
      modelKey: "plugin-model",
      enableThinking: true,
    });
  });

  it("插件来源：返回对话本来会用的模型与用户默认思考开关，不是插件指定的", () => {
    const plugin = { pluginOrigin: ORIGIN };
    expect(firstPin(plugin, THREAD, "plugin-model", true)).toEqual({
      modelKey: "user-default",
      enableThinking: false,
    });
    expect(firstPin(plugin, "thread-pinned", "plugin-model", true).modelKey).toBe("pinned-model");
  });
});

describe("stagedModeDue / boundaryOf", () => {
  const state = {
    stagedModeByThread: { [THREAD]: { fromMode: "chat", abandonConfirmed: false } },
    modeByThread: { [THREAD]: "agent" },
    pendingModeBoundaryByThread: { [THREAD]: BOUNDARY },
  } as unknown as ChatState;

  it("普通发送：暂存切档与发送档位一致时要先提交，挂起边界随本轮携带", () => {
    expect(stagedModeDue(state, THREAD, "agent", {})).toBe(true);
    expect(boundaryOf(state, THREAD, {})).toBe(BOUNDARY);
  });

  it("插件来源：不提交暂存切档、不消费挂起边界", () => {
    expect(stagedModeDue(state, THREAD, "agent", { pluginOrigin: ORIGIN })).toBe(false);
    expect(boundaryOf(state, THREAD, { pluginOrigin: ORIGIN })).toBeUndefined();
  });
});

describe("turnContext", () => {
  it("普通发送保留团队点名与无人值守三项", () => {
    expect(turnContext(loadedOptions())).toEqual({
      team: { directMemberIds: ["m1"] },
      unattended: true,
      unattendedProfile: "full",
      scheduleRunId: "sched-1",
    });
  });

  it("插件来源只带来源，团队与无人值守都不带", () => {
    const context = turnContext(loadedOptions({ pluginOrigin: ORIGIN }));
    expect(context).toEqual({ team: undefined, pluginOrigin: ORIGIN });
    expect(context).not.toHaveProperty("unattended");
  });

  it("@ 同事名单普通发送才带，空名单与插件来源都不写键", () => {
    const mentionColleagues = [{ userUuid: "u-1", displayName: "Alice" }];
    expect(turnContext(loadedOptions({ mentionColleagues })).mentionColleagues).toEqual(
      mentionColleagues,
    );
    expect(turnContext(loadedOptions({ mentionColleagues: [] }))).not.toHaveProperty(
      "mentionColleagues",
    );
    const lite = turnContext(loadedOptions({ mentionColleagues, pluginOrigin: ORIGIN }));
    expect(lite).not.toHaveProperty("mentionColleagues");
  });
});

describe("pluginOrigin wire / metadata", () => {
  it("没有来源时为空对象，请求与段 metadata 形状不变", () => {
    expect(pluginOriginWire(undefined)).toEqual({});
    expect(pluginOriginMetadata(undefined)).toEqual({});
  });

  it("请求里是 snake_case，metadata 不记实例 id", () => {
    expect(pluginOriginWire(ORIGIN)).toEqual({
      plugin_origin: {
        plugin_id: "demo.notes",
        instance_id: "inst-1",
        run_id: "run-1",
        surface_kind: "workspace",
      },
    });
    expect(pluginOriginMetadata(ORIGIN)).toEqual({
      pluginOrigin: { pluginId: "demo.notes", runId: "run-1", surfaceKind: "workspace" },
    });
  });
});
