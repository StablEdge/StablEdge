/**
 * `runMove`：规则表里的命令分发到 store 的哪个方法（Q322 加了本人开始做 / 停下；
 * 同事派给我的任务走派任务那套开始做 / 撤回开始）。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const runReceivedStart = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../colleague/receivedStart", () => ({ runReceivedStart }));

import { useIssuesStore } from "../issuesStore";
import { runMove } from "./useBoardMove";

const close = vi.fn(async () => undefined);
const resume = vi.fn(async () => undefined);
const selfStart = vi.fn(async () => undefined);
const selfStop = vi.fn(async () => undefined);

describe("runMove", () => {
  beforeEach(() => {
    for (const fn of [close, resume, selfStart, selfStop, runReceivedStart]) fn.mockClear();
    useIssuesStore.setState({ close, resume, selfStart, selfStop });
  });

  it("selfStart / selfStop 分发到 store.selfStart / selfStop，不碰其他命令", async () => {
    await runMove("selfStart", "iss-1");
    expect(selfStart).toHaveBeenCalledWith("iss-1");
    await runMove("selfStop", "iss-1");
    expect(selfStop).toHaveBeenCalledWith("iss-1");
    expect(close).not.toHaveBeenCalled();
    expect(resume).not.toHaveBeenCalled();
  });

  it("receivedStart / receivedStop 走派任务的开始做 / 撤回开始，不走本人的开始做 / 停下", async () => {
    await runMove("receivedStart", "iss-1");
    expect(runReceivedStart).toHaveBeenLastCalledWith("iss-1", "start");
    await runMove("receivedStop", "iss-1");
    expect(runReceivedStart).toHaveBeenLastCalledWith("iss-1", "stop");
    expect(selfStart).not.toHaveBeenCalled();
    expect(selfStop).not.toHaveBeenCalled();
  });

  it("close / resume 照旧；stop / assign 不调命令", async () => {
    await runMove("close", "iss-1");
    expect(close).toHaveBeenCalledWith("iss-1", "completed", "");
    await runMove("resume", "iss-1");
    expect(resume).toHaveBeenCalledWith("iss-1", "");
    await runMove("stop", "iss-1");
    await runMove("assign", "iss-1");
    expect(selfStart).not.toHaveBeenCalled();
    expect(selfStop).not.toHaveBeenCalled();
    expect(runReceivedStart).not.toHaveBeenCalled();
  });

  it("失败原样抛出，交给看板提示条", async () => {
    selfStart.mockRejectedValueOnce(new Error("boom"));
    await expect(runMove("selfStart", "iss-1")).rejects.toThrow("boom");
  });
});
