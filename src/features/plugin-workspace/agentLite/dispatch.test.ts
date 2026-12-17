/**
 * `agent.lite.*` 的统一入口：权限、参数形状（snake_case → 引擎请求）、返回形状、引擎错误 → bridge 错误。
 * 引擎、查询、历史、跳转各有自己的用例，这里换成替身；`agent.trigger`、截图、发送上下文见
 * dispatchTrigger.test.ts。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  PLUGIN_WORKSPACE_ERROR as ERROR,
  PLUGIN_WORKSPACE_METHOD as METHOD,
} from "../../../generated/pluginWorkspaceProtocol";
import {
  PLUGIN_AGENT_LITE_ERROR_KIND as KIND,
  PluginAgentLiteError,
  type PluginAgentLiteErrorDetails,
  type PluginAgentLiteErrorKind,
} from "../../plugin-agent-lite";
import { AGENT_CAPABILITY, AGENT_LITE_METHODS } from "./constants";
import { handleAgentBridgeMethod, type AgentBridgeSurface } from "./dispatch";

const engine = vi.hoisted(() => ({ send: vi.fn(), stop: vi.fn() }));
vi.mock("../../plugin-agent-lite", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../plugin-agent-lite")>()),
  sendPluginAgentLite: engine.send,
  stopPluginAgentLiteRun: engine.stop,
}));

const queries = vi.hoisted(() => ({ threads: vi.fn(), models: vi.fn(), projects: vi.fn() }));
vi.mock("./queries", () => ({
  listAgentLiteThreads: queries.threads,
  listAgentLiteModels: queries.models,
  listAgentLiteProjects: queries.projects,
}));

const history = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("./threadMessages", () => ({ getAgentLiteThreadMessages: history.get }));

const reveal = vi.hoisted(() => ({ run: vi.fn(), showChatPage: vi.fn() }));
vi.mock("./reveal", () => ({
  revealAgentLiteThread: reveal.run,
  showChatPage: reveal.showChatPage,
}));

const ORIGIN = { pluginId: "demo.notes", instanceId: "inst-1", surfaceKind: "page" } as const;

function surface(capabilities: string[] = [AGENT_CAPABILITY.LITE]): AgentBridgeSurface {
  return { origin: ORIGIN, capabilities };
}

function call(method: string, params: Record<string, unknown> = {}, target = surface()) {
  return handleAgentBridgeMethod(method, params, target);
}

function invalid(field: string) {
  return { code: ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST, details: { field } };
}

beforeEach(() => {
  vi.clearAllMocks();
  engine.send.mockResolvedValue({ runId: "run-1", threadId: "thread-1", queued: false });
  engine.stop.mockResolvedValue({ stopped: true });
});

describe("归属与权限", () => {
  it("不归它管的方法不处理，交回调用方", async () => {
    await expect(call(METHOD.STORAGE_GET, { key: "k" })).resolves.toEqual({ handled: false });
  });

  it.each([...AGENT_LITE_METHODS])("没有 agent.lite 权限时 %s 被拒，不碰引擎", async (method) => {
    const withoutLite = surface([AGENT_CAPABILITY.TRIGGER, AGENT_CAPABILITY.CAPTURE]);

    await expect(
      call(method, { message: "hi", thread_id: "thread-1", user_activated: true }, withoutLite),
    ).rejects.toMatchObject({ code: ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED });

    expect(engine.send).not.toHaveBeenCalled();
    expect(engine.stop).not.toHaveBeenCalled();
    expect(queries.threads).not.toHaveBeenCalled();
    expect(history.get).not.toHaveBeenCalled();
    expect(reveal.run).not.toHaveBeenCalled();
  });

  it("只有 agent.lite 没有 agent.trigger 时 agent.trigger 被拒", async () => {
    await expect(call(METHOD.AGENT_TRIGGER, { message: "hi" })).rejects.toMatchObject({
      code: ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
    });
    expect(engine.send).not.toHaveBeenCalled();
  });
});

describe("agent.lite.send 的参数与返回", () => {
  it("字段名换成引擎的写法，只取契约里的字段，返回 run_id / thread_id / queued", async () => {
    engine.send.mockResolvedValue({ runId: "run-9", threadId: "thread-9", queued: true });
    const capability = { kind: "mcp_server", target: "github" };

    const reply = await call(METHOD.AGENT_LITE_SEND, {
      message: "帮我整理一下",
      thread: { kind: "new", project_id: "ws-1", title: "周报", extra: 1 },
      model_key: "fast-model",
      summon: { skills: ["pptx"], capabilities: [capability], extra: 1 },
    });

    expect(reply).toEqual({
      handled: true,
      result: { run_id: "run-9", thread_id: "thread-9", queued: true },
    });
    expect(engine.send).toHaveBeenCalledExactlyOnceWith({
      origin: ORIGIN,
      message: "帮我整理一下",
      thread: { kind: "new", projectId: "ws-1", title: "周报" },
      modelKey: "fast-model",
      summon: { skills: ["pptx"], capabilities: [capability] },
    });
  });

  it("null 和 undefined 都当作没给", async () => {
    await call(METHOD.AGENT_LITE_SEND, {
      message: "hi",
      thread: null,
      model_key: null,
      summon: null,
      capture_blob_id: undefined,
      capture_provider_id: undefined,
    });

    expect(engine.send).toHaveBeenCalledExactlyOnceWith({ origin: ORIGIN, message: "hi" });
  });

  it("thread 指定对话时带上对话 id", async () => {
    await call(METHOD.AGENT_LITE_SEND, {
      message: "hi",
      thread: { kind: "id", thread_id: "thread-7" },
    });

    expect(engine.send.mock.calls[0][0]).toMatchObject({
      thread: { kind: "id", threadId: "thread-7" },
    });
  });

  it.each([
    [{ message: 1 }, "message"],
    [{ message: "x", thread: "thread-1" }, "thread"],
    [{ message: "x", thread: { kind: "other" } }, "thread"],
    [{ message: "x", thread: { kind: "id" } }, "thread.thread_id"],
    [{ message: "x", thread: { kind: "new", project_id: 3 } }, "thread.project_id"],
    [{ message: "x", thread: { kind: "new", title: 3 } }, "thread.title"],
    [{ message: "x", model_key: 1 }, "model_key"],
    [{ message: "x", summon: ["pptx"] }, "summon"],
  ])("类型不对的参数 %j 被拒，details.field 是 %s", async (params, field) => {
    await expect(call(METHOD.AGENT_LITE_SEND, params)).rejects.toMatchObject(invalid(field));
    expect(engine.send).not.toHaveBeenCalled();
  });
});

describe("引擎错误换成 bridge 错误", () => {
  const cases: Array<[PluginAgentLiteErrorKind, string]> = [
    [KIND.THREAD_NOT_FOUND, ERROR.PLUGIN_AGENT_LITE_THREAD_NOT_FOUND],
    [KIND.PROJECT_NOT_FOUND, ERROR.PLUGIN_AGENT_LITE_PROJECT_NOT_FOUND],
    [KIND.MODEL_NOT_ALLOWED, ERROR.PLUGIN_AGENT_LITE_MODEL_NOT_ALLOWED],
    [KIND.REJECTED, ERROR.PLUGIN_AGENT_LITE_REJECTED],
    [KIND.UNAVAILABLE, ERROR.PLUGIN_AGENT_LITE_UNAVAILABLE],
    [KIND.INVALID_REQUEST, ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST],
  ];

  it.each(cases)("%s → %s", async (kind, code) => {
    engine.send.mockRejectedValue(new PluginAgentLiteError(kind));

    const error: unknown = await call(METHOD.AGENT_LITE_SEND, { message: "hi" }).catch(
      (caught: unknown) => caught,
    );

    expect(error).toMatchObject({ code, retryable: false });
    expect(error).not.toHaveProperty("details");
  });

  it("details 只带 reason / host_error_code / field 三个字段", async () => {
    const details: PluginAgentLiteErrorDetails = {
      reason: "send_rejected",
      hostErrorCode: "CHAT_STREAM_BUSY",
      field: "summon.skills[3]",
    };
    engine.send.mockRejectedValue(new PluginAgentLiteError(KIND.REJECTED, details));

    const error: unknown = await call(METHOD.AGENT_LITE_SEND, { message: "hi" }).catch(
      (caught: unknown) => caught,
    );

    expect(error).toMatchObject({ code: ERROR.PLUGIN_AGENT_LITE_REJECTED });
    expect((error as { details: unknown }).details).toEqual({
      reason: "send_rejected",
      host_error_code: "CHAT_STREAM_BUSY",
      field: "summon.skills[3]",
    });
  });

  it("不是代码式短字符串的值（上游原文之类）不带给插件", async () => {
    engine.send.mockRejectedValue(
      new PluginAgentLiteError(KIND.REJECTED, {
        reason: "upstream said: quota exceeded for sk-abc",
        hostErrorCode: "HOST_X",
      }),
    );

    const error: unknown = await call(METHOD.AGENT_LITE_SEND, { message: "hi" }).catch(
      (caught: unknown) => caught,
    );

    expect((error as { details: unknown }).details).toEqual({ host_error_code: "HOST_X" });
  });

  it("不是引擎抛的错误原样抛出", async () => {
    const hostError = Object.assign(new Error("denied"), { code: "PLUGIN_BLOB_NOT_FOUND" });
    engine.send.mockRejectedValue(hostError);

    await expect(call(METHOD.AGENT_LITE_SEND, { message: "hi" })).rejects.toBe(hostError);
  });
});

describe("其余 agent.lite 方法", () => {
  it("stop 只带本插件 id 和对话 id", async () => {
    const reply = await call(METHOD.AGENT_LITE_STOP, { thread_id: "thread-1" });

    expect(reply.result).toEqual({ stopped: true });
    expect(engine.stop).toHaveBeenCalledExactlyOnceWith({ pluginId: ORIGIN.pluginId }, "thread-1");
  });

  it.each([METHOD.AGENT_LITE_STOP, METHOD.AGENT_LITE_THREADS_GET, METHOD.AGENT_LITE_REVEAL])(
    "%s 缺 thread_id 被拒",
    async (method) => {
      for (const params of [{}, { thread_id: "" }, { thread_id: 7 }]) {
        await expect(call(method, params)).rejects.toMatchObject(invalid("thread_id"));
      }
    },
  );

  it("threads.get 省略 limit 取 50，before 原样传", async () => {
    history.get.mockResolvedValue({ messages: [], has_more: false });

    await call(METHOD.AGENT_LITE_THREADS_GET, { thread_id: "thread-1" });
    await call(METHOD.AGENT_LITE_THREADS_GET, { thread_id: "thread-1", limit: 200, before: "m9" });

    expect(history.get).toHaveBeenNthCalledWith(1, ORIGIN.pluginId, "thread-1", 50, undefined);
    expect(history.get).toHaveBeenNthCalledWith(2, ORIGIN.pluginId, "thread-1", 200, "m9");
  });

  it.each([0, 201, 1.5, "5", -1])(
    "threads.get 的 limit=%j 不在 1 到 200 的整数内，被拒",
    async (limit) => {
      await expect(
        call(METHOD.AGENT_LITE_THREADS_GET, { thread_id: "thread-1", limit }),
      ).rejects.toMatchObject(invalid("limit"));
      expect(history.get).not.toHaveBeenCalled();
    },
  );

  it.each(["", 9])("threads.get 的 before=%j 不是非空字符串，被拒", async (before) => {
    await expect(
      call(METHOD.AGENT_LITE_THREADS_GET, { thread_id: "thread-1", before }),
    ).rejects.toMatchObject(invalid("before"));
  });

  it("三个列表方法各走各的查询，threads.list 只按本插件 id 查", async () => {
    queries.threads.mockReturnValue({ threads: [] });
    queries.models.mockResolvedValue({ models: [] });
    queries.projects.mockResolvedValue({ projects: [] });

    expect((await call(METHOD.AGENT_LITE_THREADS_LIST)).result).toEqual({ threads: [] });
    expect((await call(METHOD.AGENT_LITE_MODELS_LIST)).result).toEqual({ models: [] });
    expect((await call(METHOD.AGENT_LITE_PROJECTS_LIST)).result).toEqual({ projects: [] });
    expect(queries.threads).toHaveBeenCalledExactlyOnceWith(ORIGIN.pluginId);
  });

  it("reveal 的手势标记只认布尔 true", async () => {
    reveal.run.mockResolvedValue({});

    await call(METHOD.AGENT_LITE_REVEAL, { thread_id: "thread-1", user_activated: true });
    await call(METHOD.AGENT_LITE_REVEAL, { thread_id: "thread-1", user_activated: "true" });
    await call(METHOD.AGENT_LITE_REVEAL, { thread_id: "thread-1" });

    expect(reveal.run.mock.calls).toEqual([
      ["thread-1", true],
      ["thread-1", false],
      ["thread-1", false],
    ]);
  });
});
