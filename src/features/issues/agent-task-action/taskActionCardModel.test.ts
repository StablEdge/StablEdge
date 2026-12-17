import { describe, expect, it } from "vitest";
import {
  taskActionAnswer,
  TASK_ACTION_MARKER,
  type TaskActionSpec,
} from "../../../entities/chat/taskActionConfirmKind";
import {
  detailRows,
  doneReceipt,
  execKeys,
  failedCodeOf,
  isNotPendingFailure,
  pageRequestOf,
  taskActionStatus,
  toThreadKey,
} from "./taskActionCardModel";
import { failedReceipt, TASK_ACTION_CODE } from "./taskActionErrors";
import { splitPendingKey } from "./taskActionKey";

const base: TaskActionSpec = {
  action: "accept",
  itemKey: "colleague_task:s-1",
  issueId: "",
  reason: "",
  comment: "",
  toThread: "this",
  threadId: "thread-a",
  source: "colleague_task",
  reviewVia: null,
  execPreview: { silent: false, reason: "not_allowlisted" },
  wouldAccept: false,
  title: "整理周报",
  from: "张三",
  dueAt: null,
};

const answer = (marker: string, receipt = "") => taskActionAnswer("q1", marker, receipt);

describe("taskActionStatus", () => {
  it("按确认标记取结局", () => {
    expect(taskActionStatus(answer(TASK_ACTION_MARKER.DONE), false)).toBe("approved");
    expect(taskActionStatus(answer(TASK_ACTION_MARKER.FAILED, "X"), false)).toBe("failed");
    expect(taskActionStatus(answer(TASK_ACTION_MARKER.CANCELLED), false)).toBe("cancelled");
  });

  it("没答：过期 / 等待", () => {
    expect(taskActionStatus(undefined, true)).toBe("expired");
    expect(taskActionStatus(undefined, false)).toBe("waiting");
    expect(taskActionStatus("not json", false)).toBe("waiting");
  });
});

describe("失败码", () => {
  it("从 `CODE: 说明` 取码，认出「已不在等」", () => {
    const failed = answer(
      TASK_ACTION_MARKER.FAILED,
      failedReceipt(TASK_ACTION_CODE.NOT_PENDING, "gone"),
    );
    expect(failedCodeOf(failed)).toBe(TASK_ACTION_CODE.NOT_PENDING);
    expect(isNotPendingFailure(failed)).toBe(true);
    expect(failedCodeOf(answer(TASK_ACTION_MARKER.DONE))).toBe("");
  });

  it("说明与码相同不重复", () => {
    expect(failedReceipt("A", "A")).toBe("A");
    expect(failedReceipt("A", "")).toBe("A");
    expect(failedReceipt("A", "b")).toBe("A: b");
  });
});

describe("落点与回执", () => {
  it("按来源落到待办页的对应条目", () => {
    expect(pageRequestOf(base)).toEqual({ offerId: "s-1" });
    expect(pageRequestOf({ ...base, itemKey: "declined_back:i-2" })).toEqual({ issueId: "i-2" });
    expect(pageRequestOf({ ...base, itemKey: "external:k-3" })).toEqual({ intakeId: "k-3" });
    expect(pageRequestOf({ ...base, action: "approve", itemKey: "", issueId: "i-9" })).toEqual({
      issueId: "i-9",
    });
    expect(pageRequestOf({ ...base, itemKey: "bad" })).toEqual({});
  });

  it("key 拆分只认第一个冒号", () => {
    expect(splitPendingKey("colleague_request:a:b")).toEqual({
      source: "colleague_request",
      rawId: "a:b",
    });
    expect(splitPendingKey(":x")).toBeNull();
    expect(splitPendingKey("x:")).toBeNull();
  });

  it("回执语言无关", () => {
    expect(doneReceipt({ ...base, toThread: "self" })).toBe("accept to_thread=self");
    expect(doneReceipt({ ...base, action: "decline" })).toBe("decline");
  });
});

describe("详情行", () => {
  it("空字段不出行；只有 accept 有交给谁与执行方式", () => {
    expect(detailRows(base, "").map((row) => row.value)).toEqual(["张三"]);
    expect(toThreadKey(base)).toBe("question.taskAction.toThread.this");
    expect(execKeys(base)).toEqual({
      mode: "question.taskAction.exec.confirm",
      reason: "question.taskAction.execReason.not_allowlisted",
    });
    const decline = { ...base, action: "decline" as const, reason: "没空" };
    expect(toThreadKey(decline)).toBeNull();
    expect(execKeys(decline)).toBeNull();
    expect(detailRows(decline, "").map((row) => row.value)).toEqual(["张三", "没空"]);
  });
});
