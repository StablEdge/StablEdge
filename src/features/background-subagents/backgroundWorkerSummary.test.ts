import { beforeEach, describe, expect, expectTypeOf, it } from "vitest";
import type { BackgroundWorkerSummary } from "./backgroundWorkerSummary";
import {
  useBackgroundSubagentStore,
  type BackgroundWorkerSummary as StoreWorkerSummary,
} from "./backgroundSubagentStore";
import { noteWokenSleeps } from "./sleepWokenTracker";
import { SLEEP_JOB_KIND } from "./terminalBackground";

const THREAD = "thread-a";
const PAST_WAKE_AT_MS = 1_000;

function sleepJob(workerId: string, wakeAtMs: number): BackgroundWorkerSummary {
  return {
    worker_id: workerId,
    kind: SLEEP_JOB_KIND,
    shell_id: String(wakeAtMs),
    name: "sleep",
    title: "sleep",
    status: "running",
    started_at_ms: 0,
  };
}

beforeEach(() => {
  useBackgroundSubagentStore.setState({ byThread: {}, polled: {}, woken: {} });
});

describe("BackgroundWorkerSummary 下沉为叶子模块", () => {
  it("store 仍按原名导出同一个类型", () => {
    expectTypeOf<StoreWorkerSummary>().toEqualTypeOf<BackgroundWorkerSummary>();
  });

  it("tracker 照旧记下过了唤醒时刻才消失的 sleep", () => {
    const woken = noteWokenSleeps({}, THREAD, [sleepJob("w1", PAST_WAKE_AT_MS)], []);
    expect(woken).toEqual({ [THREAD]: ["w1"] });
  });

  it("store 替换在跑名单时经 tracker 记下到点唤醒的 sleep", () => {
    const store = useBackgroundSubagentStore.getState();
    store.setThread(THREAD, { running: [sleepJob("w1", PAST_WAKE_AT_MS)], undelivered: 0 });
    useBackgroundSubagentStore.getState().setThread(THREAD, { running: [], undelivered: 0 });
    expect(useBackgroundSubagentStore.getState().woken).toEqual({ [THREAD]: ["w1"] });
  });
});
