import { describe, expect, it } from "vitest";
import { parseExtDecideConfirm } from "./extDecideConfirmKind";

const item = (taskAction: Record<string, unknown>) => ({ task_action: taskAction });

describe("parseExtDecideConfirm", () => {
  it("取出 decide_external 题面", () => {
    const spec = parseExtDecideConfirm(
      item({
        action: "decide_external",
        decision: "reject",
        platform: "some_approval",
        url: "https://example.com/a/1",
        intake_id: "in-1",
        reason: "材料不全",
        thread_id: "thread-1",
        preview: { title: "报销单", from: "张三", due_at: 1_700_000_000_000 },
      }),
    );
    expect(spec).toEqual({
      decision: "reject",
      platform: "some_approval",
      url: "https://example.com/a/1",
      intakeId: "in-1",
      issueId: "",
      reason: "材料不全",
      threadId: "thread-1",
      title: "报销单",
      from: "张三",
      dueAt: 1_700_000_000_000,
    });
  });

  it("别的动作、不认识的方向、缺目标都返回 null", () => {
    expect(parseExtDecideConfirm(item({ action: "accept", intake_id: "in-1" }))).toBeNull();
    expect(
      parseExtDecideConfirm(item({ action: "decide_external", decision: "maybe", intake_id: "x" })),
    ).toBeNull();
    expect(
      parseExtDecideConfirm(item({ action: "decide_external", decision: "approve" })),
    ).toBeNull();
    expect(parseExtDecideConfirm({})).toBeNull();
  });

  it("只认 http(s) 链接，截止时间不是数字时为 null", () => {
    const spec = parseExtDecideConfirm(
      item({
        action: "decide_external",
        decision: "approve",
        issue_id: "is-1",
        url: "javascript:alert(1)",
        preview: { due_at: "tomorrow" },
      }),
    );
    expect(spec?.url).toBe("");
    expect(spec?.dueAt).toBeNull();
    expect(spec?.issueId).toBe("is-1");
  });
});
