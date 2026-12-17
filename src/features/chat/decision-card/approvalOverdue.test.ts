import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../../entities/chat/types";
import { useCardTimeoutStore } from "../../../stores/cardTimeoutStore";
import { awaitUntimedSettings, isPendingApprovalOverdue } from "./approvalOverdue";

const sidecarFetch = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/sidecar", () => ({ sidecarFetch }));

const NOW = 1_700_000_000_000;
const SECONDS = 360;
const SIX_HOURS_MS = 6 * 3600 * 1000;

function permission(createdAt: number, metadata: Record<string, unknown> = {}): ChatSegment {
  return {
    id: "perm-1",
    threadId: "thread-1",
    turnId: "turn-1",
    seqNo: 1,
    createdAt,
    role: "assistant",
    segType: "tool_permission",
    content: "",
    metadata: { approvalId: "a1", toolName: "shell_execute", timeoutSeconds: SECONDS, ...metadata },
  } as ChatSegment;
}

const stale = permission(NOW - SIX_HOURS_MS);

beforeEach(() => {
  useCardTimeoutStore.setState({
    untimed: [],
    confirmedUntimed: [],
    releasedAt: {},
    loaded: true,
    saving: false,
  });
});

afterEach(() => {
  vi.useRealTimers();
  sidecarFetch.mockReset();
});

describe("isPendingApprovalOverdue", () => {
  it("pending（含缺 status）且过了 createdAt + timeoutSeconds：算过期；没到期不算", () => {
    expect(isPendingApprovalOverdue(stale, NOW)).toBe(true);
    expect(
      isPendingApprovalOverdue(permission(NOW - SIX_HOURS_MS, { status: "pending" }), NOW),
    ).toBe(true);
    expect(isPendingApprovalOverdue(permission(NOW - 1000), NOW)).toBe(false);
  });

  it("已有结局的卡、不是确认卡的段、没给时限的卡：都不算", () => {
    for (const status of ["approved", "denied", "expired"]) {
      expect(isPendingApprovalOverdue(permission(NOW - SIX_HOURS_MS, { status }), NOW)).toBe(false);
    }
    expect(isPendingApprovalOverdue({ ...stale, segType: "ask_question" }, NOW)).toBe(false);
    expect(
      isPendingApprovalOverdue(permission(NOW - SIX_HOURS_MS, { timeoutSeconds: 0 }), NOW),
    ).toBe(false);
  });

  it("还没从 sidecar 读到限时设置：不判过期", () => {
    useCardTimeoutStore.setState({ loaded: false });
    expect(isPendingApprovalOverdue(stale, NOW)).toBe(false);
  });

  it("这一类经 sidecar 确认不限时：不判过期；只是本地乐观切换、还没确认的不算", () => {
    useCardTimeoutStore.setState({ untimed: ["shell"] });
    expect(isPendingApprovalOverdue(stale, NOW)).toBe(true);
    useCardTimeoutStore.setState({ confirmedUntimed: ["shell"] });
    expect(isPendingApprovalOverdue(stale, NOW)).toBe(false);
  });

  it("卡活着时这一类被确认改成过不限时：截止时间已撤掉，改回限时也不过期", () => {
    const createdAt = NOW - SIX_HOURS_MS;
    useCardTimeoutStore.setState({ releasedAt: { shell: [createdAt + 1000] } });
    expect(isPendingApprovalOverdue(stale, NOW)).toBe(false);
  });

  it("截止时间早于「改成不限时」的时刻：照样过期（与手机端 released 同语义）", () => {
    const deadline = NOW - SIX_HOURS_MS + SECONDS * 1000;
    useCardTimeoutStore.setState({ releasedAt: { shell: [deadline + 1000] } });
    expect(isPendingApprovalOverdue(stale, NOW)).toBe(true);
  });
});

describe("cardTimeoutStore.syncFromSnapshot", () => {
  it("只有 sidecar 回包写 confirmedUntimed，并记下新改成不限时的时刻", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    useCardTimeoutStore.getState().syncFromSnapshot(["shell"]);
    useCardTimeoutStore.getState().syncFromSnapshot(["shell"]);
    const state = useCardTimeoutStore.getState();
    expect(state.confirmedUntimed).toEqual(["shell"]);
    expect(state.releasedAt.shell).toEqual([NOW]);
  });

  it("保存失败回滚的乐观值不进 confirmedUntimed", async () => {
    sidecarFetch.mockRejectedValue(new Error("offline"));
    await expect(useCardTimeoutStore.getState().setUntimed(["shell"])).rejects.toThrow("offline");
    expect(useCardTimeoutStore.getState().confirmedUntimed).toEqual([]);
  });
});

describe("awaitUntimedSettings", () => {
  it("读设置一直不回：到时限就放行，不抛错", async () => {
    vi.useFakeTimers();
    useCardTimeoutStore.setState({ loaded: false });
    sidecarFetch.mockReturnValue(new Promise(() => undefined));
    const done = vi.fn();
    void awaitUntimedSettings(50).then(done);
    await vi.advanceTimersByTimeAsync(50);
    expect(done).toHaveBeenCalled();
    expect(useCardTimeoutStore.getState().loaded).toBe(false);
  });

  it("读设置抛错：不抛错，按没读到处理", async () => {
    useCardTimeoutStore.setState({ loaded: false });
    sidecarFetch.mockImplementation(() => {
      throw new Error("sidecar down");
    });
    await expect(awaitUntimedSettings(50)).resolves.toBeUndefined();
    expect(useCardTimeoutStore.getState().loaded).toBe(false);
  });
});
