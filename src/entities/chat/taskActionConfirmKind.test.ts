import { describe, expect, it } from "vitest";
import {
  parseTaskActionConfirm,
  TASK_ACTION_MARKER,
  TASK_ACTION_TO_THREAD,
  taskActionAnswer,
} from "./taskActionConfirmKind";

const item = (taskAction: unknown) => ({
  input_kind: "task_action_confirm",
  task_action: taskAction,
});

describe("parseTaskActionConfirm", () => {
  it("读出动作、目标、预览与执行方式", () => {
    const spec = parseTaskActionConfirm(
      item({
        action: "accept",
        item_key: "colleague_task:s-1",
        to_thread: "new",
        thread_id: "thread-a",
        source: "colleague_task",
        would_accept: true,
        exec_preview: { silent: true, reason: "vertical_superior" },
        preview: { title: "整理周报", from: "张三", due_at: 1_700_000_000_000 },
      }),
    );
    expect(spec).toMatchObject({
      action: "accept",
      itemKey: "colleague_task:s-1",
      toThread: TASK_ACTION_TO_THREAD.NEW,
      threadId: "thread-a",
      wouldAccept: true,
      execPreview: { silent: true, reason: "vertical_superior" },
      title: "整理周报",
      from: "张三",
      dueAt: 1_700_000_000_000,
    });
  });

  it("验收动作读 issue_id 与 review_via", () => {
    const spec = parseTaskActionConfirm(
      item({ action: "return", issue_id: "i-1", reason: "缺数据", review_via: "colleague" }),
    );
    expect(spec).toMatchObject({
      action: "return",
      issueId: "i-1",
      reason: "缺数据",
      reviewVia: "colleague",
    });
  });

  it("不认识的取值落到安全缺省", () => {
    const spec = parseTaskActionConfirm(
      item({ action: "decline", item_key: "external:x", to_thread: "elsewhere", review_via: "?" }),
    );
    expect(spec?.toThread).toBe(TASK_ACTION_TO_THREAD.THIS);
    expect(spec?.reviewVia).toBeNull();
    expect(spec?.execPreview).toBeNull();
    expect(spec?.wouldAccept).toBe(false);
  });

  it("动作不认识、缺目标、缺题面都返回 null", () => {
    expect(parseTaskActionConfirm(item({ action: "delete", item_key: "a:b" }))).toBeNull();
    expect(parseTaskActionConfirm(item({ action: "accept" }))).toBeNull();
    expect(parseTaskActionConfirm({ input_kind: "task_action_confirm" })).toBeNull();
    expect(parseTaskActionConfirm(item(["accept"]))).toBeNull();
  });
});

describe("taskActionAnswer", () => {
  it("只回确认标记与回执", () => {
    expect(JSON.parse(taskActionAnswer("q1", TASK_ACTION_MARKER.FAILED, "X: y"))).toEqual({
      answers: [{ question_id: "q1", selected: ["task_action_failed"], free_text: "X: y" }],
    });
  });
});
