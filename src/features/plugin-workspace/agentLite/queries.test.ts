/**
 * `agent.lite.threads.list` / `models.list` / `projects.list` 的白名单投影（契约 §3.3、§3.4、§8），
 * 以及 `agent.lite.reveal`（契约 §3.5、第 10 节第 7 条）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLUGIN_WORKSPACE_ERROR as ERROR } from "../../../generated/pluginWorkspaceProtocol";
import { logger } from "../../../platform/log";
import {
  PLUGIN_AGENT_LITE_ERROR_KIND as KIND,
  PLUGIN_AGENT_LITE_REJECT_REASON as REASON,
  useOwnedThreadsStore,
} from "../../plugin-agent-lite";
import { PLUGIN_AGENT_TRIGGERED_DOM_EVENT } from "./constants";
import { listAgentLiteModels, listAgentLiteProjects, listAgentLiteThreads } from "./queries";
import { installAgentRevealForeground, revealAgentLiteThread } from "./reveal";

interface FakeThread {
  id: string;
  title: string;
  workspaceUuid?: string | null;
  updatedAt: number;
  secret?: string;
}
const chat = vi.hoisted(() => ({
  threads: [] as FakeThread[],
  streamingByThread: {} as Record<string, unknown>,
  refreshThreadList: vi.fn(),
  switchThread: vi.fn(),
}));
vi.mock("../../../stores/chatStore", () => ({ useChatStore: { getState: () => chat } }));

const SETTLED = "ready";
const models = vi.hoisted(() => ({
  state: { catalogStatus: "ready", models: [] as unknown[], selectedModelKey: "" },
  awaitCatalog: vi.fn(),
}));
vi.mock("../../../stores/modelStore", () => ({ useModelStore: { getState: () => models.state } }));
vi.mock("../../../stores/chatActions/sendModelGate", () => ({
  awaitModelCatalog: models.awaitCatalog,
  isCatalogSettled: (status: string) => status === "ready",
}));

const workspaces = vi.hoisted(() => ({
  state: null as { workspaces: unknown[] } | null,
  load: vi.fn(),
}));
vi.mock("../../../stores/workspaceStore", () => ({
  useWorkspaceStore: { getState: () => ({ state: workspaces.state, load: workspaces.load }) },
}));

const PLUGIN = "demo.notes";

function own(...threadIds: string[]): void {
  const threads = Object.fromEntries(
    threadIds.map((threadId) => [threadId, { pluginId: PLUGIN, createdAt: 1 }]),
  );
  useOwnedThreadsStore.setState({
    threads: { ...threads, foreign: { pluginId: "other.plugin", createdAt: 1 } },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("window", new EventTarget());
  chat.threads = [];
  chat.streamingByThread = {};
  chat.refreshThreadList.mockResolvedValue(undefined);
  models.state = { catalogStatus: SETTLED, models: [], selectedModelKey: "" };
  workspaces.state = null;
  workspaces.load.mockResolvedValue(undefined);
  useOwnedThreadsStore.setState({ threads: {} });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("threads.list", () => {
  it("只列本插件建的、还在列表里的对话，最近更新的在前；只给契约里的五个字段", () => {
    own("t-old", "t-new", "t-deleted");
    chat.threads = [
      { id: "t-old", title: "旧", workspaceUuid: "ws-1", updatedAt: 10, secret: "x" },
      { id: "t-new", title: "新", updatedAt: 30 },
      { id: "foreign", title: "别的插件的", updatedAt: 40 },
      { id: "t-user", title: "用户自己的", updatedAt: 50 },
    ];
    chat.streamingByThread = { "t-new": { streamId: "s1" } };

    expect(listAgentLiteThreads(PLUGIN)).toEqual({
      threads: [
        { thread_id: "t-new", title: "新", project_id: null, updated_at: 30, running: true },
        { thread_id: "t-old", title: "旧", project_id: "ws-1", updated_at: 10, running: false },
      ],
    });
  });

  it("一条都没建过：空列表", () => {
    chat.threads = [{ id: "t-user", title: "用户自己的", updatedAt: 50 }];

    expect(listAgentLiteThreads(PLUGIN)).toEqual({ threads: [] });
  });
});

describe("models.list", () => {
  it("只给 model_key / name / is_default；名称优先用显示名", async () => {
    models.state = {
      catalogStatus: SETTLED,
      models: [
        { key: "fast", displayName: "快速", label: "fast-v1", provider: "p", price: 1 },
        { key: "deep", displayName: "", label: "deep-v2" },
      ],
      selectedModelKey: "deep",
    };

    await expect(listAgentLiteModels()).resolves.toEqual({
      models: [
        { model_key: "fast", name: "快速", is_default: false },
        { model_key: "deep", name: "deep-v2", is_default: true },
      ],
    });
    expect(models.awaitCatalog).not.toHaveBeenCalled();
  });

  it("目录还没定论：等它刷新一次再给", async () => {
    models.state = { catalogStatus: "loading", models: [], selectedModelKey: "" };
    models.awaitCatalog.mockImplementation(async () => {
      models.state = {
        catalogStatus: SETTLED,
        models: [{ key: "fast", displayName: "快速", label: "fast-v1" }],
        selectedModelKey: "fast",
      };
    });

    await expect(listAgentLiteModels()).resolves.toEqual({
      models: [{ model_key: "fast", name: "快速", is_default: true }],
    });
    expect(models.awaitCatalog).toHaveBeenCalledOnce();
  });

  it("等过一次仍没定论：报暂不可用，不说成「一个模型都没有」", async () => {
    models.state = { catalogStatus: "loading", models: [], selectedModelKey: "" };
    models.awaitCatalog.mockResolvedValue(undefined);

    await expect(listAgentLiteModels()).rejects.toMatchObject({
      kind: KIND.UNAVAILABLE,
      details: { reason: REASON.MODEL_CATALOG_UNAVAILABLE },
    });
  });
});

describe("projects.list", () => {
  it("只给 project_id 和 name（不给路径）", async () => {
    workspaces.state = {
      workspaces: [
        { uuid: "ws-1", name: "官网", path: "D:/work/site" },
        { uuid: "ws-2", name: "周报", path: "D:/work/report" },
      ],
    };

    await expect(listAgentLiteProjects()).resolves.toEqual({
      projects: [
        { project_id: "ws-1", name: "官网" },
        { project_id: "ws-2", name: "周报" },
      ],
    });
    expect(workspaces.load).not.toHaveBeenCalled();
  });

  it("工作区状态还没加载：先加载一次；加载后仍没有就给空列表", async () => {
    workspaces.load.mockImplementationOnce(async () => {
      workspaces.state = { workspaces: [{ uuid: "ws-1", name: "官网" }] };
    });

    await expect(listAgentLiteProjects()).resolves.toEqual({
      projects: [{ project_id: "ws-1", name: "官网" }],
    });
    workspaces.state = null;
    await expect(listAgentLiteProjects()).resolves.toEqual({ projects: [] });
    expect(workspaces.load).toHaveBeenCalledTimes(2);
  });
});

describe("reveal", () => {
  const shown = vi.fn();

  beforeEach(() => {
    shown.mockReset();
    window.addEventListener(PLUGIN_AGENT_TRIGGERED_DOM_EVENT, shown);
    chat.threads = [{ id: "t-user", title: "用户自己的", updatedAt: 1 }];
  });

  it("没有用户手势：拒绝，不切对话", async () => {
    await expect(revealAgentLiteThread("t-user", false)).rejects.toMatchObject({
      code: ERROR.PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED,
    });
    expect(chat.switchThread).not.toHaveBeenCalled();
    expect(shown).not.toHaveBeenCalled();
  });

  it("有手势：切到这条对话（不限于本插件建的）、应用切到对话页、主窗口带到前台", async () => {
    const foreground = vi.fn();
    const dispose = installAgentRevealForeground(foreground);

    await expect(revealAgentLiteThread("t-user", true)).resolves.toEqual({});
    dispose();

    expect(chat.switchThread).toHaveBeenCalledExactlyOnceWith("t-user");
    expect(shown).toHaveBeenCalledOnce();
    expect(foreground).toHaveBeenCalledOnce();
    expect(chat.refreshThreadList).not.toHaveBeenCalled();
  });

  it("列表里没有：重拉一次，拉到了就切过去", async () => {
    chat.refreshThreadList.mockImplementationOnce(async () => {
      chat.threads = [{ id: "t-fresh", title: "刚建的", updatedAt: 2 }];
    });

    await expect(revealAgentLiteThread("t-fresh", true)).resolves.toEqual({});
    expect(chat.switchThread).toHaveBeenCalledExactlyOnceWith("t-fresh");
  });

  it("重拉后仍没有：对话不存在，不切、不跳页", async () => {
    await expect(revealAgentLiteThread("t-gone", true)).rejects.toMatchObject({
      kind: KIND.THREAD_NOT_FOUND,
    });
    expect(chat.refreshThreadList).toHaveBeenCalledOnce();
    expect(chat.switchThread).not.toHaveBeenCalled();
    expect(shown).not.toHaveBeenCalled();
  });

  it("带到前台失败只记日志，应用内的切换照样算成功；卸载后不再调用", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const foreground = vi.fn().mockRejectedValue(new Error("window gone"));
    const dispose = installAgentRevealForeground(foreground);

    await expect(revealAgentLiteThread("t-user", true)).resolves.toEqual({});
    dispose();
    await expect(revealAgentLiteThread("t-user", true)).resolves.toEqual({});

    expect(warn).toHaveBeenCalledOnce();
    expect(foreground).toHaveBeenCalledOnce();
    expect(chat.switchThread).toHaveBeenCalledTimes(2);
  });
});
