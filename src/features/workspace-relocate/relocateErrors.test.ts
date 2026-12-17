import { describe, expect, it } from "vitest";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { relocateFailure } from "./relocateErrors";

function err(code: string, details?: Record<string, unknown>) {
  return new CommandError({ code, message: code, retryable: false, details: details as never });
}

const names: Record<string, string> = { "ws-y": "Yankee" };
const nameOf = (uuid: string) => names[uuid];

describe("relocateFailure", () => {
  it("标识属于别的项目：优先用宿主给的名字，其次查本地清单，都没有就不带名字", () => {
    const code = ERROR_CODE.WORKSPACE_RELOCATE_MARKER_MISMATCH;
    expect(
      relocateFailure(err(code, { markerUuid: "ws-x", markerWorkspaceName: "X" }), nameOf),
    ).toEqual({ key: "relocate.error.markerMismatchNamed", params: { name: "X" } });
    expect(relocateFailure(err(code, { markerUuid: "ws-y" }), nameOf)).toEqual({
      key: "relocate.error.markerMismatchNamed",
      params: { name: "Yankee" },
    });
    expect(relocateFailure(err(code, { markerUuid: "ws-q" }), nameOf)).toEqual({
      key: "relocate.error.markerMismatch",
    });
  });

  it("有对话在跑：按 runningThreadIds 计数，没给时算 1", () => {
    const code = ERROR_CODE.WORKSPACE_RELOCATE_THREAD_RUNNING;
    expect(relocateFailure(err(code, { runningThreadIds: ["a", "b"] }), nameOf).params).toEqual({
      count: 2,
    });
    expect(relocateFailure(err(code), nameOf).params).toEqual({ count: 1 });
  });

  it("过期可重选、项目没了要刷新、其余按码给文案", () => {
    expect(relocateFailure(err(ERROR_CODE.WORKSPACE_RELOCATE_PLAN_STALE), nameOf).retry).toBe(true);
    expect(
      relocateFailure(err(ERROR_CODE.WORKSPACE_RELOCATE_TARGET_NOT_FOUND), nameOf).refresh,
    ).toBe(true);
    expect(relocateFailure(err(ERROR_CODE.WORKSPACE_RELOCATE_NOT_DIRECTORY), nameOf).key).toBe(
      "relocate.error.notDirectory",
    );
    expect(relocateFailure(err(ERROR_CODE.WORKSPACE_RELOCATE_KIND_UNSUPPORTED), nameOf).key).toBe(
      "relocate.error.kindUnsupported",
    );
    expect(relocateFailure(new Error("boom"), nameOf)).toEqual({
      key: "relocate.error.failed",
      params: { error: "boom" },
    });
  });
});
