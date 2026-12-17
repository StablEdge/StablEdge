/**
 * 场景计数（0.4.5 止血 a / c，前端侧）：编辑器开着一个文件，当前对话流式输出 200 个增量
 * （段列表每次换新数组、本对话改动列表刷新、git 代次变化），统计：
 * - 跨对话待审改动查找打到宿主的次数（`edit_changes_find_by_path`）；
 * - 查找结果 store 被写的次数；
 * - 问题导航重新解析用户段的次数、来源 Map 换引用的次数。
 *
 * 只用基线已有的导出，可以原样拣到基线 45a89e43c 上跑：断言是修复后的上限，基线上会失败，
 * 但 `[b5-metric]` 行照样打印。运行：
 * `npx vitest run src/features/perf-metrics/b5StreamingMetrics.test.tsx`
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoreApi, UseBoundStore } from "zustand";
import type { ChatSegment } from "../../entities/chat/types";
import type { EditChange, EditChangeOwner } from "../../generated/commands";
import { SUBAGENT_WAKE_MARKER } from "../background-subagents/subagentWakeText";

/** git store 桩：本文件所在仓库的快照代次与全局代次。 */
interface MockGit {
  version: number;
  repoVersion: number;
  snapshotForPath: (path: string | null | undefined) => { version: number } | null;
}

const h = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  parses: { count: 0 },
  ids: {
    path: "D:/ws/a.ts",
    agentFile: "D:/ws/b.ts",
    repoPrefix: "D:/ws/",
    workspace: "ws",
    current: "t-current",
    other: "t-other",
  },
}));

vi.mock("../../platform/invoke", () => ({
  invokeCmd: h.invokeCmd,
  CommandError: { is: () => false },
}));
vi.mock("../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope-1" }));
vi.mock("../../stores/chatStore", async () => {
  const { create } = await import("zustand");
  return {
    useChatStore: create(() => ({
      threads: [
        { id: h.ids.current, title: "当前", workspaceUuid: h.ids.workspace },
        { id: h.ids.other, title: "另一个", workspaceUuid: h.ids.workspace },
      ],
      segmentsByThread: {} as Record<string, ChatSegment[]>,
      renderPagesByThread: {},
    })),
  };
});
vi.mock("../../stores/workspaceStore", async () => {
  const { create } = await import("zustand");
  return { useWorkspaceStore: create(() => ({ state: null })) };
});
vi.mock("../../stores/gitStore", async () => {
  const { create } = await import("zustand");
  return {
    isNewFileChangeKind: () => false,
    useGitStore: create<MockGit>()((_set, get) => ({
      version: 1,
      repoVersion: 1,
      snapshotForPath: (path) =>
        path?.startsWith(h.ids.repoPrefix) ? { version: get().repoVersion } : null,
    })),
  };
});
vi.mock("../chat/question-nav/peerQuestions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../chat/question-nav/peerQuestions")>();
  return {
    ...actual,
    // 问题来源对每个用户段解析一次就调用一次它：拿来数解析次数。
    isPeerUserSegment: (segment: ChatSegment) => {
      h.parses.count += 1;
      return actual.isPeerUserSegment(segment);
    },
  };
});

import { useChatStore } from "../../stores/chatStore";
import { useEditChangesStore } from "../../stores/editChangesStore";
import { useGitStore as gitStoreModule } from "../../stores/gitStore";
import { useLoadedQuestionSources } from "../chat/question-nav/useLoadedQuestionSources";
import {
  resetPendingEditOwnersForTest,
  usePendingEditOwnersStore,
} from "../editor/pending-edits/pendingEditOwnersStore";
import { usePendingEditTarget } from "../editor/pending-edits/usePendingEditTarget";

const useGitStore = gitStoreModule as unknown as UseBoundStore<StoreApi<MockGit>>;
const SCENARIO = "streaming-200";
const FIND = "edit_changes_find_by_path";
/** 流式增量数与间隔（假时钟）。 */
const STREAM_STEPS = 200;
const STEP_MS = 100;
/** 每隔这么多个增量 git 刷新一次本仓库快照（写盘工具结果后的刷新）。 */
const REPO_REFRESH_EVERY = 10;
/** 已加载的历史轮数（每轮一个用户段 + 一个助手段）；每隔几轮是一条子代理结论。 */
const HISTORY_TURNS = 50;
const SPECIAL_TURN_EVERY = 5;
/** 修复后的查找结果有效期（`PENDING_LOOKUP_TTL_MS`，基线没有这个常量，这里按值写）。 */
const FIXED_LOOKUP_TTL_MS = 5_000;

const { path: PATH, current: CURRENT, other: OTHER } = h.ids;
const WAKE = `${SUBAGENT_WAKE_MARKER}以下是结论：\n\n### operator「改样式」· 完成 · 用时 0:30\nworker_id: w-1\n\n改好了`;

let seq = 0;

function segment(turnId: string, segType: ChatSegment["segType"], content: string): ChatSegment {
  seq += 1;
  return {
    id: `seg-${seq}`,
    threadId: CURRENT,
    turnId,
    seqNo: seq,
    createdAt: seq,
    role: segType === "user" ? "user" : "assistant",
    segType,
    content,
  };
}

function history(): ChatSegment[] {
  const out: ChatSegment[] = [];
  for (let turn = 0; turn < HISTORY_TURNS; turn += 1) {
    const special = turn % SPECIAL_TURN_EVERY === 0;
    out.push(segment(`u${turn}`, "user", special ? WAKE : `问题 ${turn}`));
    out.push(segment(`u${turn}`, "assistant_final", `回答 ${turn}`));
  }
  return out;
}

function change(path: string, added: number): EditChange {
  return {
    path,
    kind: "modified",
    added,
    removed: 0,
    churnAdded: added,
    churnRemoved: 0,
    binary: false,
  };
}

const OTHER_OWNER: EditChangeOwner = {
  threadId: OTHER,
  parentThreadId: null,
  title: null,
  change: change(PATH, 1),
  updatedAt: 1,
};

function findCalls(): number {
  return h.invokeCmd.mock.calls.filter((call) => call[0] === FIND).length;
}

function metric(name: string, value: number): void {
  console.info(`[b5-metric] ${SCENARIO} ${name}=${value}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  seq = 0;
  h.parses.count = 0;
  resetPendingEditOwnersForTest();
  useEditChangesStore.setState({ changesByThread: {}, batchesByThread: {} });
  useGitStore.setState({ version: 1, repoVersion: 1 });
  useChatStore.setState({ segmentsByThread: { [CURRENT]: history() }, renderPagesByThread: {} });
  h.invokeCmd.mockImplementation(async (cmd: string) => (cmd === FIND ? [OTHER_OWNER] : []));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("[b5-metric] 流式输出 200 个增量", () => {
  it("待审查找、store 写入、问题来源解析都不随增量数线性增长", async () => {
    let ownerSets = 0;
    const unsubscribe = usePendingEditOwnersStore.subscribe(() => {
      ownerSets += 1;
    });
    const { result } = renderHook(() => ({
      target: usePendingEditTarget(PATH, CURRENT),
      sources: useLoadedQuestionSources(CURRENT, true),
    }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const parsesAfterMount = h.parses.count;
    let sourceIdentityChanges = 0;
    let previousSources = result.current.sources;

    for (let step = 0; step < STREAM_STEPS; step += 1) {
      act(() => {
        const segments = useChatStore.getState().segmentsByThread[CURRENT] ?? [];
        useChatStore.setState({
          segmentsByThread: {
            [CURRENT]: [...segments, segment("live", "assistant_final", `增量 ${step}`)],
          },
        });
        useEditChangesStore.setState({
          changesByThread: { [CURRENT]: [change(h.ids.agentFile, step + 1)] },
        });
        useGitStore.setState((s) => ({
          version: s.version + 1,
          repoVersion: step % REPO_REFRESH_EVERY === 0 ? s.repoVersion + 1 : s.repoVersion,
        }));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(STEP_MS);
      });
      if (result.current.sources !== previousSources) sourceIdentityChanges += 1;
      previousSources = result.current.sources;
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FIXED_LOOKUP_TTL_MS);
    });
    unsubscribe();

    const userSegments = HISTORY_TURNS;
    const streamParses = h.parses.count - parsesAfterMount;
    metric("steps", STREAM_STEPS);
    metric("find_by_path_ipc", findCalls());
    metric("pending_owner_store_sets", ownerSets);
    metric("question_source_parses_mount", parsesAfterMount);
    metric("question_source_parses_stream", streamParses);
    metric("question_source_map_identity_changes", sourceIdentityChanges);

    // 正确性：别的对话对同一文件的待审改动照样显示。
    expect(result.current.target.origin).toBe("other");
    expect(result.current.target.threadId).toBe(OTHER);
    expect(result.current.sources.get("u0")?.source).toBe("subagent");

    // 修复后的上限。
    const durationMs = STREAM_STEPS * STEP_MS + FIXED_LOOKUP_TTL_MS;
    expect(findCalls()).toBeLessThanOrEqual(1 + Math.ceil(durationMs / FIXED_LOOKUP_TTL_MS));
    expect(ownerSets).toBeLessThanOrEqual(1);
    expect(parsesAfterMount).toBeLessThanOrEqual(userSegments);
    expect(streamParses).toBe(0);
    expect(sourceIdentityChanges).toBe(0);
  });
});
