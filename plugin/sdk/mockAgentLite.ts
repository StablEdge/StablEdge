import type {
  PluginAccountApi,
  PluginAccountBalance,
  PluginAccountUsage,
  PluginAccountUsageByModel,
  PluginAgentLiteApi,
  PluginAgentLiteEventMap,
  PluginAgentLiteMessage,
  PluginAgentLiteModel,
  PluginAgentLiteProject,
  PluginAgentLiteRunEvent,
  PluginAgentLiteSendOptions,
  PluginAgentLiteThread,
  PluginAgentLiteThreadTarget,
  StablEdgePluginApi,
} from "./workspace";

/** 与 `agent.trigger` 模拟共用：`{ kind: "current" }` 落到这条对话。 */
export const MOCK_CURRENT_THREAD_ID = "mock-thread";
export const MOCK_AGENT_LITE_RUN_EVENT: keyof PluginAgentLiteEventMap = "agent.lite.run";
/** 宿主未规定默认页大小，mock 取一个便于自测的值；上限与 schema 一致。 */
export const MOCK_AGENT_LITE_PAGE_LIMIT = 50;
export const MOCK_AGENT_LITE_PAGE_MAX = 200;
const MOCK_THREAD_PREFIX = "mock-lite-thread-";
const MOCK_RUN_PREFIX = "mock-lite-run-";
const MOCK_MESSAGE_PREFIX = "mock-lite-message-";
const MOCK_THREAD_TITLE = "Mock thread";
/** 回复在 send 返回后的下一轮事件循环推出。 */
const MOCK_RUN_DELAY_MS = 0;
const MOCK_UNIT = "CNY";
const MOCK_MODEL: PluginAgentLiteModel = {
  model_key: "mock-model",
  name: "Mock Model",
  is_default: true,
};
const MOCK_PROJECT: PluginAgentLiteProject = { project_id: "mock-project", name: "Mock Project" };
const MOCK_BUDGET = "100.00";
const MOCK_USED = "12.34";
const MOCK_REMAINING = "87.66";
const MOCK_TOTAL_TOKENS = 1234;
const ERROR = {
  THREAD_NOT_FOUND: "PLUGIN_AGENT_LITE_THREAD_NOT_FOUND",
  PROJECT_NOT_FOUND: "PLUGIN_AGENT_LITE_PROJECT_NOT_FOUND",
  MODEL_NOT_ALLOWED: "PLUGIN_AGENT_LITE_MODEL_NOT_ALLOWED",
  PERMISSION_DENIED: "PLUGIN_WORKSPACE_PERMISSION_DENIED",
} as const;

export interface MockAgentLiteOptions {
  /**
   * 浏览器 mock 下 `agent.lite.send` 的回复文本（`completed` 事件的 `text`）；省略时回显用户消息。
   * 抛错即模拟发送被拒。
   */
  onAgentLiteSend?: (
    options: PluginAgentLiteSendOptions,
  ) => Promise<string | void> | string | void;
  /** 覆盖 `agent.lite.models.list` 的默认单模型列表。 */
  agentLiteModels?: PluginAgentLiteModel[];
  /** 覆盖 `agent.lite.projects.list` 的默认单项目列表。 */
  agentLiteProjects?: PluginAgentLiteProject[];
  /** 覆盖三个账号接口的返回，例如模拟 `status: "unavailable"`。 */
  accountBalance?: PluginAccountBalance;
  accountUsageByModel?: PluginAccountUsageByModel;
  accountUsage?: PluginAccountUsage;
}

type Emit = (name: string, payload: unknown) => Promise<unknown>;

interface MockThread {
  thread: PluginAgentLiteThread;
  messages: PluginAgentLiteMessage[];
  pending?: ReturnType<typeof setTimeout>;
  runId?: string;
}

function mockError(code: string, message: string) {
  return Object.assign(new Error(message), { code, retryable: false });
}

/** `period` 形如 `2026-11`，取本机当前月份。 */
function currentPeriod(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function createMockAccountApi(options: MockAgentLiteOptions): PluginAccountApi {
  const period = () => ({ period: currentPeriod(), unit: MOCK_UNIT }) as const;
  return {
    balance: {
      get: async () =>
        structuredClone(options.accountBalance) ?? {
          status: "ok",
          ...period(),
          unlimited: false,
          budget: MOCK_BUDGET,
          used: MOCK_USED,
          remaining: MOCK_REMAINING,
          block_reason: null,
        },
    },
    usage: {
      byModel: async () =>
        structuredClone(options.accountUsageByModel) ?? {
          status: "ok",
          ...period(),
          items: [
            {
              model_key: MOCK_MODEL.model_key,
              model_name: MOCK_MODEL.name,
              amount: MOCK_USED,
              total_tokens: MOCK_TOTAL_TOKENS,
            },
          ],
        },
      get: async () =>
        structuredClone(options.accountUsage) ?? {
          status: "ok",
          ...period(),
          used: MOCK_USED,
          total_tokens: MOCK_TOTAL_TOKENS,
        },
    },
  };
}

/**
 * 浏览器 mock：`agent`（含 `lite`）与 `account`。对话只存在内存里，都算「本插件建的对话」；
 * 不模拟排队、截图、手势核实和审批，宿主行为以 Rust 实现为准。
 */
export function createMockAgentApi(
  options: MockAgentLiteOptions,
  emit: Emit,
): { agent: StablEdgePluginApi["agent"]; account: PluginAccountApi } {
  const threads = new Map<string, MockThread>();
  let sequence = 0;
  const models = () => options.agentLiteModels ?? [MOCK_MODEL];
  const projects = () => options.agentLiteProjects ?? [MOCK_PROJECT];
  const createThread = (threadId: string, projectId: string | null, title?: string) => {
    const entry: MockThread = {
      thread: {
        thread_id: threadId,
        title: title ?? MOCK_THREAD_TITLE,
        project_id: projectId,
        updated_at: Date.now(),
        running: false,
      },
      messages: [],
    };
    threads.set(threadId, entry);
    return entry;
  };
  const resolveThread = (fields: PluginAgentLiteSendOptions): MockThread => {
    const target: PluginAgentLiteThreadTarget = fields.thread ?? { kind: "current" };
    if (target.kind === "id") {
      const found = threads.get(target.thread_id);
      if (!found) throw mockError(ERROR.THREAD_NOT_FOUND, `Unknown thread: ${target.thread_id}`);
      return found;
    }
    if (target.kind === "current") {
      return threads.get(MOCK_CURRENT_THREAD_ID) ?? createThread(MOCK_CURRENT_THREAD_ID, null);
    }
    const projectId = target.project_id ?? null;
    if (projectId !== null && !projects().some((item) => item.project_id === projectId)) {
      throw mockError(ERROR.PROJECT_NOT_FOUND, `Unknown project: ${projectId}`);
    }
    return createThread(`${MOCK_THREAD_PREFIX}${++sequence}`, projectId, target.title);
  };
  const appendMessage = (entry: MockThread, role: PluginAgentLiteMessage["role"], text: string) => {
    const now = Date.now();
    entry.messages.push({ id: `${MOCK_MESSAGE_PREFIX}${++sequence}`, role, text, created_at: now });
    entry.thread.updated_at = now;
  };
  const emitRun = (payload: PluginAgentLiteRunEvent) => emit(MOCK_AGENT_LITE_RUN_EVENT, payload);
  const finishRun = async (entry: MockThread, runId: string, reply: string) => {
    const base = { run_id: runId, thread_id: entry.thread.thread_id };
    entry.pending = undefined;
    await emitRun({ ...base, phase: "started" });
    await emitRun({ ...base, phase: "delta", text: reply });
    appendMessage(entry, "assistant", reply);
    entry.thread.running = false;
    entry.runId = undefined;
    await emitRun({ ...base, phase: "completed", text: reply });
  };
  const ownThread = (threadId: string) => {
    const entry = threads.get(threadId);
    if (!entry) {
      throw mockError(ERROR.PERMISSION_DENIED, `Not a thread of this plugin: ${threadId}`);
    }
    return entry;
  };

  const lite: PluginAgentLiteApi = {
    send: async (input) => {
      const fields: PluginAgentLiteSendOptions =
        typeof input === "string" ? { message: input } : structuredClone(input);
      if (fields.model_key && !models().some((item) => item.model_key === fields.model_key)) {
        throw mockError(ERROR.MODEL_NOT_ALLOWED, `Model not allowed: ${fields.model_key}`);
      }
      const entry = resolveThread(fields);
      const reply: string =
        (await options.onAgentLiteSend?.(structuredClone(fields))) ?? fields.message;
      const runId = `${MOCK_RUN_PREFIX}${++sequence}`;
      appendMessage(entry, "user", fields.message);
      entry.thread.running = true;
      entry.runId = runId;
      // 宿主受理后才返回，事件在返回之后推。
      entry.pending = setTimeout(() => void finishRun(entry, runId, reply), MOCK_RUN_DELAY_MS);
      return { run_id: runId, thread_id: entry.thread.thread_id, queued: false };
    },
    stop: async (threadId) => {
      const entry = threads.get(threadId);
      if (!entry?.pending || !entry.runId) return { stopped: false };
      clearTimeout(entry.pending);
      const base = { run_id: entry.runId, thread_id: threadId };
      entry.pending = undefined;
      entry.runId = undefined;
      entry.thread.running = false;
      await emitRun({ ...base, phase: "stopped" });
      return { stopped: true };
    },
    threads: {
      list: async () => ({ threads: [...threads.values()].map(({ thread }) => ({ ...thread })) }),
      get: async (threadId, page = {}) => {
        const { messages } = ownThread(threadId);
        const limit = Math.min(page.limit ?? MOCK_AGENT_LITE_PAGE_LIMIT, MOCK_AGENT_LITE_PAGE_MAX);
        const cursor = page.before ? messages.findIndex((item) => item.id === page.before) : -1;
        const end = cursor >= 0 ? cursor : messages.length;
        const start = Math.max(0, end - limit);
        return {
          messages: messages.slice(start, end).map((item) => ({ ...item })),
          has_more: start > 0,
        };
      },
    },
    models: { list: async () => ({ models: models().map((item) => ({ ...item })) }) },
    projects: { list: async () => ({ projects: projects().map((item) => ({ ...item })) }) },
    reveal: async (threadId) => {
      if (!threads.has(threadId)) {
        throw mockError(ERROR.THREAD_NOT_FOUND, `Unknown thread: ${threadId}`);
      }
      return {};
    },
  };

  const agent: StablEdgePluginApi["agent"] = {
    trigger: async () => ({
      trigger_id: crypto.randomUUID(),
      thread_id: MOCK_CURRENT_THREAD_ID,
      sent: true,
    }),
    request: async () => ({ request_id: crypto.randomUUID(), migrated_to_chat: true }),
    subscribe: async () => ({ subscribed: false, migrated_to_chat: true }),
    lite,
  };
  return { agent, account: createMockAccountApi(options) };
}
