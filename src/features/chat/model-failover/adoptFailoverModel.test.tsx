// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.hoisted(() => vi.fn());

vi.mock("../../../api/client", () => ({
  apiClient: { ensureFreshToken: vi.fn(), getAgent: vi.fn() },
}));
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../../stores/chatPersistence", () => ({
  saveThreadNow: vi.fn(),
  scheduleSave: vi.fn(),
}));
vi.mock("../../../stores/chatActions/streamRecovery", () => ({
  attachStreamListener: vi.fn(async () => undefined),
  detachStream: vi.fn(),
  requestAbortStream: vi.fn(),
  recoverHostActiveStreams: vi.fn(),
}));

import { initI18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { createSendActions } from "../../../stores/chatActions/sendActions";
import { resolveThreadModelKey, useModelStore, type ChatModel } from "../../../stores/modelStore";
import { nearestOfferedEffort, resolveThreadEffort } from "../../../stores/threadEffort";
import { ModelSelector } from "../../../components/Chat/ModelSelector";
import { ModelFailoverNotice } from "./FailoverNotices";

const THREAD = "t-failover";
const OTHER = "t-other";
const effort = (id: string) => ({ id, display_name: id });

/** X：原模型，有「最大」档；Y：兜底模型，只有低 / 高两档。 */
const X: ChatModel = {
  key: "deepseek-flash",
  label: "DeepSeek V4.1 Flash",
  displayName: "DeepSeek V4.1 Flash",
  thinkingEfforts: [effort("low"), effort("medium"), effort("high"), effort("max")],
};
const Y: ChatModel = {
  key: "gpt-sol",
  label: "GPT-6.1 Sol",
  displayName: "GPT-6.1 Sol",
  thinkingEfforts: [effort("low"), effort("high")],
};

const Z: ChatModel = { key: "kimi-k3", label: "Kimi K3", displayName: "Kimi K3" };

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function render(node: React.ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root?.render(node));
  return host;
}

function setupChat() {
  const state: any = {
    activeThreadId: THREAD,
    segmentsByThread: { [THREAD]: [], [OTHER]: [] },
    streamingByThread: {},
    statusTextByThread: {},
    errorNoticeByThread: {},
    threads: [
      { id: THREAD, title: "a", createdAt: 1, updatedAt: 1 },
      { id: OTHER, title: "b", createdAt: 1, updatedAt: 1 },
    ],
    createThread: vi.fn(),
  };
  const set = (update: any) => {
    Object.assign(state, typeof update === "function" ? update(state) : update);
  };
  return createSendActions(set, () => state);
}

/** 按输入框的口径发一条：模型按对话解析，档位按 `resolveThreadEffort` 解析。 */
async function sendFromComposer(): Promise<{ model_key?: string; reasoning_effort?: string }> {
  const s = useModelStore.getState();
  const modelKey = resolveThreadModelKey(s, THREAD);
  setupChat().sendMessage({
    threadId: THREAD,
    content: "下一条",
    enableThinking: true,
    reasoningEffort: resolveThreadEffort(s, THREAD, modelKey) ?? undefined,
  });
  await vi.waitFor(() =>
    expect(invokeCmd.mock.calls.some(([cmd]) => cmd === CMD.AGENT_SEND_MESSAGE)).toBe(true),
  );
  const call = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.AGENT_SEND_MESSAGE);
  return (call?.[1] as { request: { model_key?: string; reasoning_effort?: string } }).request;
}

const notice = () => (
  <ModelFailoverNotice
    fromModel={X.key}
    toModel={Y.key}
    reason="transient_exhausted"
    threadId={THREAD}
  />
);
const adoptButton = () =>
  host?.querySelector<HTMLButtonElement>("[data-testid='model-failover-adopt']") ?? null;

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invokeCmd.mockReset();
  invokeCmd.mockResolvedValue(undefined);
  useModelStore.setState({
    models: [X, Y],
    selectedModelKey: X.key,
    enableThinking: true,
    modelByThread: { [THREAD]: X.key, [OTHER]: X.key },
    thinkingByThread: {},
    effortByModel: { [X.key]: "max" },
    effortByThread: {},
    catalogStatus: "ready",
  });
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

describe("ModelFailoverNotice「以后改用」", () => {
  it("文案说明本轮由 Y 完成、下一条仍用 X；不点按钮时下一轮仍发 X", async () => {
    const el = render(notice());
    expect(el.textContent).toContain("本轮已由 GPT-6.1 Sol 完成；下一条仍用 DeepSeek V4.1 Flash");
    expect(adoptButton()?.textContent).toBe("以后改用 GPT-6.1 Sol");

    const request = await sendFromComposer();
    expect(request.model_key).toBe(X.key);
    expect(request.reasoning_effort).toBe("max");
  });

  it("点按钮后选择器显示 Y、档位从「最大」降到最近一档，下一轮发 Y", async () => {
    render(
      <>
        {notice()}
        <ModelSelector threadId={THREAD} />
      </>,
    );
    act(() => adoptButton()?.click());

    const state = useModelStore.getState();
    expect(state.modelByThread[THREAD]).toBe(Y.key);
    expect(state.effortByThread[THREAD]).toBe("high");
    expect(adoptButton()).toBeNull();
    expect(host?.textContent).toContain("此对话已改用 GPT-6.1 Sol");
    const selectorButtons = Array.from(host?.querySelectorAll("button") ?? []);
    expect(selectorButtons.some((b) => b.textContent?.includes("GPT-6.1 Sol"))).toBe(true);
    expect(selectorButtons.some((b) => b.textContent?.includes("DeepSeek V4.1 Flash"))).toBe(false);

    const request = await sendFromComposer();
    expect(request.model_key).toBe(Y.key);
    expect(request.reasoning_effort).toBe("high");
  });

  it("只改这条对话：其他对话、全局最近使用与按模型档位记忆都不变", () => {
    render(notice());
    act(() => adoptButton()?.click());

    const state = useModelStore.getState();
    expect(state.modelByThread[OTHER]).toBe(X.key);
    expect(state.selectedModelKey).toBe(X.key);
    expect(state.effortByModel).toEqual({ [X.key]: "max" });
    expect(state.effortByThread[OTHER]).toBeUndefined();
  });

  it("点按钮后仍可在选择器里手动切回 X，下一轮发 X", async () => {
    render(notice());
    act(() => adoptButton()?.click());
    act(() => useModelStore.getState().setThreadModel(THREAD, X.key));

    expect(adoptButton()?.textContent).toBe("以后改用 GPT-6.1 Sol");
    const request = await sendFromComposer();
    expect(request.model_key).toBe(X.key);
    expect(request.reasoning_effort).toBe("max");
  });

  it("用户之后另选第三个模型 Z 时，旧横幅只说本轮，不再断言下一条用 X", () => {
    useModelStore.setState({ models: [X, Y, Z], modelByThread: { [THREAD]: Z.key } });
    const el = render(notice());
    expect(el.textContent).toBe(
      "DeepSeek V4.1 Flash 调用失败（多次重试仍失败），本轮已由 GPT-6.1 Sol 完成" +
        "以后改用 GPT-6.1 Sol",
    );
    expect(el.textContent).not.toContain("下一条仍用");
    expect(el.textContent).not.toContain("此对话已改用");
    expect(adoptButton()).not.toBeNull();
  });

  it("Y 不在可用清单里时不显示按钮", () => {
    useModelStore.setState({ models: [X] });
    render(notice());
    expect(adoptButton()).toBeNull();
  });

  it("主模型恢复切回时只说已切回，不说调用失败，也没有「以后改用」", () => {
    const el = render(
      <ModelFailoverNotice
        fromModel={Y.key}
        toModel={X.key}
        reason="primary_restored"
        threadId={THREAD}
      />,
    );
    expect(el.textContent).toBe(
      "DeepSeek V4.1 Flash 已恢复，本轮已从 GPT-6.1 Sol 切回 DeepSeek V4.1 Flash",
    );
    expect(host?.querySelector("[data-testid='model-failover-restored-notice']")).not.toBeNull();
    expect(adoptButton()).toBeNull();
  });
});

describe("nearestOfferedEffort", () => {
  const models = [X, Y, { ...Y, key: "no-effort", thinkingEfforts: [] }];

  it("目标模型提供该档位时原样沿用", () => {
    expect(nearestOfferedEffort(models, Y.key, "low")).toBe("low");
  });

  it("不提供时取最近一档，等距取低的一档", () => {
    expect(nearestOfferedEffort(models, Y.key, "max")).toBe("high");
    expect(nearestOfferedEffort(models, Y.key, "medium")).toBe("low");
  });

  it("当前是「默认」而目标模型没有「默认」时返回 null，不映射成「最大」", () => {
    const target: ChatModel = {
      ...Y,
      key: "low-high-max",
      thinkingEfforts: [effort("low"), effort("high"), effort("max")],
    };
    expect(nearestOfferedEffort([target], target.key, "default")).toBeNull();
  });

  it("就近搜索不把「默认」当作最近一档", () => {
    const target: ChatModel = {
      ...Y,
      key: "high-default",
      thinkingEfforts: [effort("high"), effort("default")],
    };
    expect(nearestOfferedEffort([target], target.key, "max")).toBe("high");
  });

  it("目标模型没有档位或档位未知时返回 null", () => {
    expect(nearestOfferedEffort(models, "no-effort", "max")).toBeNull();
    expect(nearestOfferedEffort(models, Y.key, "turbo")).toBeNull();
    expect(nearestOfferedEffort(models, Y.key, null)).toBeNull();
  });
});
