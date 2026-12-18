import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSegment } from "../../stores/renderTurnsSegments";
import { inheritStreamFacts } from "../../stores/segmentFacts";
import { refreshNotifyArmed, scheduleNotifyCheck, stopNotify } from "./bridgeNotify";

const mocks = vi.hoisted(() => ({
  status: vi.fn(),
  notify: vi.fn(),
  host: false,
  segments: vi.fn(),
  needs: vi.fn(),
  watch: vi.fn(),
  stop: vi.fn(),
  reset: vi.fn(),
  loaded: false,
}));
vi.mock("../../stores/chatStore", () => ({
  useChatStore: {
    getState: () => ({
      threads: [{ id: "t", title: "test" }],
      streamingByThread: {},
      errorNoticeByThread: {},
    }),
  },
}));
vi.mock("../../api/mobile", () => ({
  getMobilePushKeyStatus: mocks.status,
  notifyMobile: mocks.notify,
}));
vi.mock("../../i18n/t", () => ({ tKb: (key: string) => key }));
vi.mock("../issues/questions/pendingQuestionsStore", () => ({
  usePendingQuestionsStore: { getState: () => ({ loaded: mocks.loaded, items: [] }) },
}));
vi.mock("./bridgeView", () => ({ segmentsOf: mocks.segments }));
vi.mock("./bridgeDecisions", () => ({ isPushableDecision: () => true }));
vi.mock("./scheduledPushTitle", () => ({ scheduledPushTitle: () => null }));
vi.mock("../desktop-notification/turnSummaryText", () => ({ turnSummaryText: vi.fn() }));
vi.mock("./projectionSource", () => ({ hostProjection: () => mocks.host }));
vi.mock("./snapshot", () => ({ NEED_DECISION: "d:", needsOf: mocks.needs }));
vi.mock("./scheduledRunTimeout", () => ({
  watchScheduledRunTimeouts: mocks.watch,
  resetScheduledRunTimeouts: mocks.reset,
  takeScheduledRunTimeoutTitle: () => null,
  keepScheduledRunTimeout: vi.fn(),
}));

const enabled = { relay_device_ids: ["phone"], configured: false, device_ids: [] };
const disabled = { ...enabled, relay_device_ids: [] };
const old = { id: "a:1", kind: "approval" };
const fresh = { id: "q:2", kind: "question" };
const original = [createSegment("t", "a", 1, "assistant", "tool_permission", "")];
const tick = () => vi.advanceTimersByTime(1_000);

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.host = false;
  mocks.loaded = false;
  mocks.status.mockResolvedValue(enabled);
  mocks.watch.mockReturnValue(mocks.stop);
  mocks.notify.mockResolvedValue(undefined);
  mocks.needs.mockReturnValue([old]);
  mocks.segments.mockReturnValue(original.slice());
});
afterEach(() => {
  stopNotify();
  vi.useRealTimers();
});

describe("手机通知扫描开关", () => {
  it("无推送目标与宿主投影均不查历史、不启定时看守", async () => {
    mocks.status.mockResolvedValueOnce(disabled);
    await refreshNotifyArmed();
    scheduleNotifyCheck();
    tick();
    mocks.host = true;
    await refreshNotifyArmed();
    scheduleNotifyCheck();
    tick();
    expect(mocks.segments).not.toHaveBeenCalled();
    expect(mocks.watch).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("启用不补推；纯文本沿用通知基线，新增卡片只推一次", async () => {
    const first = original.slice();
    mocks.segments.mockReturnValue(first);
    await refreshNotifyArmed();
    expect(mocks.needs).toHaveBeenCalledTimes(1);
    const next = inheritStreamFacts(first, [
      ...first,
      createSegment("t", "a", 2, "assistant", "thinking", "x"),
    ]);
    mocks.segments.mockReturnValue(next);
    scheduleNotifyCheck();
    scheduleNotifyCheck();
    tick();
    expect(mocks.needs).toHaveBeenCalledTimes(1);
    expect(mocks.notify).not.toHaveBeenCalled();
    mocks.segments.mockReturnValue([
      ...next,
      createSegment("t", "a", 3, "assistant", "ask_question", ""),
    ]);
    mocks.needs.mockReturnValue([old, fresh]);
    scheduleNotifyCheck();
    tick();
    scheduleNotifyCheck();
    tick();
    expect(mocks.needs).toHaveBeenCalledTimes(2);
    expect(mocks.notify).toHaveBeenCalledTimes(1);
    expect(mocks.notify.mock.calls[0].at(-1)).toBe(fresh.id);
  });

  it("待答变更按 id 合并：已撤销的不推，不重读任何对话", async () => {
    mocks.loaded = true;
    await refreshNotifyArmed();
    mocks.segments.mockClear();
    const item = (id: string) => ({
      question: { id, master_thread_id: "m" },
      master_title: "title",
    });
    scheduleNotifyCheck({
      decisions: {
        loaded: true,
        added: [item("new"), item("gone")] as never,
        removed: [],
      },
    });
    scheduleNotifyCheck({ decisions: { loaded: true, added: [], removed: ["gone"] } });
    tick();
    expect(mocks.segments).not.toHaveBeenCalled();
    expect(mocks.notify).toHaveBeenCalledTimes(1);
    expect(mocks.notify.mock.calls[0].at(-1)).toBe("d:new");
  });

  it("停推取消在途定时器与看守；恢复时静默建立新基线", async () => {
    await refreshNotifyArmed();
    scheduleNotifyCheck();
    mocks.status.mockResolvedValueOnce(disabled);
    await refreshNotifyArmed();
    tick();
    expect(mocks.stop).toHaveBeenCalledTimes(1);
    expect(mocks.reset).toHaveBeenCalledTimes(1);
    expect(mocks.segments).toHaveBeenCalledTimes(1);
    mocks.segments.mockReturnValue(original.slice());
    mocks.needs.mockReturnValue([fresh]);
    await refreshNotifyArmed();
    scheduleNotifyCheck();
    tick();
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("已排队的检查也复核投影来源，切回时不补发", async () => {
    await refreshNotifyArmed();
    scheduleNotifyCheck();
    mocks.host = true;
    tick();
    expect(mocks.segments).toHaveBeenCalledTimes(1);
    expect(mocks.stop).toHaveBeenCalledTimes(1);
    mocks.host = false;
    mocks.segments.mockReturnValue(original.slice());
    mocks.needs.mockReturnValue([fresh]);
    scheduleNotifyCheck();
    tick();
    expect(mocks.segments).toHaveBeenCalledTimes(2);
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("先发后到的开关读数、卸载后的响应都不能重新启动扫描", async () => {
    let finish!: (value: typeof enabled) => void;
    const delayed = () =>
      new Promise<typeof enabled>((resolve) => {
        finish = resolve;
      });
    mocks.status.mockImplementationOnce(delayed).mockResolvedValueOnce(disabled);
    const stale = refreshNotifyArmed();
    await refreshNotifyArmed();
    finish(enabled);
    await stale;
    scheduleNotifyCheck();
    tick();
    mocks.status.mockImplementationOnce(delayed);
    const pending = refreshNotifyArmed();
    stopNotify();
    finish(enabled);
    await pending;
    scheduleNotifyCheck();
    tick();
    expect(mocks.segments).not.toHaveBeenCalled();
    expect(mocks.watch).not.toHaveBeenCalled();
  });
});
