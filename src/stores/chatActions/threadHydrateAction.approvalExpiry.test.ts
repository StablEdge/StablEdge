/**
 * 水合前先读卡片限时设置，读出历史时才能把「pending 但已过截止时间」的确认卡记为过期；
 * 设置读不到（失败或一直不回）不阻塞水合、不抛错，卡保持原状。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import { CMD } from "../../platform/commands";
import { singleChunk } from "../threadChunkFixture";
import { installAccountScopeToken } from "../../platform/accountScope";
import type { ChatState } from "../chatState";
import { useCardTimeoutStore } from "../cardTimeoutStore";
import { resetThreadHydration } from "../chatHydrationGate";
import { createSegment } from "../renderTurns";
import { createEnsureThreadHydrated, resetThreadHydrationFlights } from "./threadHydrateAction";

const mocks = vi.hoisted(() => ({ invokeCmd: vi.fn(), sidecarFetch: vi.fn() }));
vi.mock("../../platform/invoke", () => ({ invokeCmd: mocks.invokeCmd }));
vi.mock("../../platform/sidecar", () => ({ sidecarFetch: mocks.sidecarFetch }));
vi.mock("../chatPersistence", () => ({
  scheduleSave: vi.fn(),
  hasPendingThreadSave: vi.fn(() => false),
}));

const TID = "thread-expiry";
const REVISION = 3;
const SIX_HOURS_MS = 6 * 3600 * 1000;

function stored(): ChatSegment[] {
  return [
    createSegment(TID, "turn-u", 1, "user", "user", "run it"),
    createSegment(TID, "turn-a", 2, "assistant", "tool_permission", "", {
      id: "card",
      createdAt: Date.now() - SIX_HOURS_MS,
      metadata: {
        approvalId: "ap-1",
        toolName: "terminal",
        status: "pending",
        timeoutSeconds: 360,
      },
    }),
  ];
}

function mockHost(segments: ChatSegment[]): void {
  mocks.invokeCmd.mockImplementation(async (command: string) => {
    if (command === CMD.THREAD_MESSAGES_LOAD_CHUNK) return singleChunk(segments, REVISION);
    if (command === CMD.THREAD_MESSAGES_LOAD_PAGE) {
      return {
        segmentsJson: "[]",
        hasMore: false,
        minSeqNo: null,
        maxSeqNo: null,
        totalCount: segments.length,
        revision: REVISION,
      };
    }
    return undefined;
  });
}

async function hydrateCard(): Promise<unknown> {
  const state = {
    segmentsByThread: {},
    hydratedRevisionByThread: {},
  } as Partial<ChatState> as ChatState;
  const set = (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) =>
    Object.assign(state, typeof partial === "function" ? partial(state) : partial);
  await createEnsureThreadHydrated(set, () => state)(TID);
  return state.segmentsByThread[TID]?.find((s) => s.id === "card")?.metadata?.status;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetThreadHydration();
  resetThreadHydrationFlights();
  installAccountScopeToken({
    authTenantId: "tenant-a",
    principalKey: "p_test",
    storageTenantKey: "tenant-a",
    storageUserKey: "p_test",
    generation: 1,
  });
  useCardTimeoutStore.setState({
    untimed: [],
    confirmedUntimed: [],
    releasedAt: {},
    loaded: false,
  });
  mockHost(stored());
});

describe("水合时确认卡按截止时间自愈", () => {
  it("先读到设置（全部限时）再读历史：过了截止时间的 pending 卡记为过期", async () => {
    mocks.sidecarFetch.mockResolvedValue({ untimed_card_categories: [] });
    expect(await hydrateCard()).toBe("expired");
    expect(mocks.sidecarFetch).toHaveBeenCalledTimes(1);
  });

  it("这一类经 sidecar 确认不限时：卡保持 pending", async () => {
    mocks.sidecarFetch.mockResolvedValue({ untimed_card_categories: ["other"] });
    expect(await hydrateCard()).toBe("pending");
  });

  it("读设置失败：水合照常完成，不判过期", async () => {
    mocks.sidecarFetch.mockRejectedValue(new Error("sidecar down"));
    expect(await hydrateCard()).toBe("pending");
  });
});
