/**
 * 子任务「中止」不能永远停在「正在中止…」：
 * - sidecar 回 cancelled 后一直等不到 worker_done → 超时向 sidecar 对账，确认已不在跑就收尾，
 *   确认不了就复位为 unconfirmed；
 * - 水合历史（ensureThreadHydrated）永不 resolve → 超时复位为 unconfirmed。
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment, WorkerGroupData } from "../../../entities/chat/types";
import { SUBAGENT_STOP_TIMEOUT_MS } from "../../../features/background-subagents/stopSubagent";
import { initI18n } from "../../../i18n";
import { useChatStore } from "../../../stores/chatStore";
import { WorkerGroupCard } from "./WorkerGroupCard";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));
const scheduleSave = vi.hoisted(() => vi.fn());
vi.mock("../../../stores/chatPersistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../stores/chatPersistence")>()),
  scheduleSave,
}));

const THREAD = "t-stop";
const WORKER = "call-stop";

function storeCard(): ChatSegment {
  return {
    id: "seg-wg",
    threadId: THREAD,
    turnId: "turn-1",
    role: "assistant",
    segType: "worker_group",
    content: "",
    seqNo: 1,
    createdAt: 0,
    metadata: {
      workerGroup: {
        workers: [{ id: WORKER, title: "检索", status: "running", parentThreadId: THREAD }],
        allDone: false,
      } satisfies WorkerGroupData,
    },
  };
}

function storeStatus(): string | undefined {
  const group = useChatStore.getState().segmentsByThread[THREAD]?.[0]?.metadata?.workerGroup as
    | WorkerGroupData
    | undefined;
  return group?.workers[0]?.status;
}

function sidecar(cancel: string, streamActive: boolean) {
  invokeCmd.mockImplementation((cmd: string) =>
    Promise.resolve(
      cmd === "agent_cancel_subagent"
        ? cancel
        : { running: [], live: { stream_active: streamActive, workers: [] } },
    ),
  );
}

function renderRunning() {
  render(
    <WorkerGroupCard
      data={{
        allDone: false,
        workers: [{ id: WORKER, title: "检索", status: "running", parentThreadId: THREAD }],
      }}
    />,
  );
}

async function clickStop() {
  await act(async () => {
    fireEvent.click(screen.getByTestId("subtask-stop"));
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  vi.useFakeTimers();
  invokeCmd.mockReset();
  scheduleSave.mockReset();
  useChatStore.setState({
    segmentsByThread: { [THREAD]: [storeCard()] },
    streamingByThread: {},
    ensureThreadHydrated: vi.fn(() => Promise.resolve()),
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("WorkerGroupCard 中止超时对账", () => {
  it("cancelling 后一直没有 worker_done：超时对账，sidecar 确认不在跑就收尾并复位按钮", async () => {
    sidecar("cancelled", false);
    renderRunning();
    await clickStop();
    expect(screen.getByText("正在中止…")).toBeInTheDocument();

    await advance(SUBAGENT_STOP_TIMEOUT_MS - 1);
    expect(screen.getByText("正在中止…")).toBeInTheDocument();

    await advance(1);
    expect(screen.queryByText("正在中止…")).not.toBeInTheDocument();
    expect(storeStatus()).toBe("cancelled");
    expect(scheduleSave).toHaveBeenCalled();
    expect(screen.getByTestId("subtask-stop")).toBeEnabled();
  });

  it("cancelling 后一直没有 worker_done 且主流还登记着：超时后复位为 unconfirmed，不收尾", async () => {
    sidecar("cancelled", true);
    renderRunning();
    await clickStop();

    await advance(SUBAGENT_STOP_TIMEOUT_MS);
    expect(screen.queryByText("正在中止…")).not.toBeInTheDocument();
    expect(screen.getByTestId("subtask-stop").getAttribute("title")).toContain("会自动同步");
    expect(storeStatus()).toBe("running");
  });

  it("水合历史永不 resolve：超时复位为 unconfirmed", async () => {
    sidecar("not_running", false);
    useChatStore.setState({
      segmentsByThread: {},
      ensureThreadHydrated: vi.fn(() => new Promise<void>(() => undefined)),
    });
    renderRunning();
    await clickStop();
    expect(screen.getByText("正在中止…")).toBeInTheDocument();

    await advance(SUBAGENT_STOP_TIMEOUT_MS);
    expect(screen.queryByText("正在中止…")).not.toBeInTheDocument();
    const stop = screen.getByTestId("subtask-stop");
    expect(stop).toBeEnabled();
    expect(stop.getAttribute("title")).toContain("会自动同步");
  });

  it("卸载后清掉对账定时器，不再向 sidecar 探测", async () => {
    sidecar("cancelled", false);
    const view = render(
      <WorkerGroupCard
        data={{
          allDone: false,
          workers: [{ id: WORKER, title: "检索", status: "running", parentThreadId: THREAD }],
        }}
      />,
    );
    await clickStop();
    view.unmount();
    const calls = invokeCmd.mock.calls.length;

    await advance(SUBAGENT_STOP_TIMEOUT_MS * 2);
    expect(invokeCmd.mock.calls.length).toBe(calls);
    expect(storeStatus()).toBe("running");
  });
});
