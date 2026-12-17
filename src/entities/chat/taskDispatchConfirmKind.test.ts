import { describe, expect, it } from "vitest";
import {
  DISPATCH_RESULT,
  dispatchReceiptText,
  INPUT_KIND_TASK_DISPATCH_CONFIRM,
  parseDispatchReceipts,
  parseTaskDispatchConfirm,
  TASK_DISPATCH_COLLEAGUES_MAX,
} from "./taskDispatchConfirmKind";

const DUE_AT = 1_795_100_000_000;

function item(taskDispatch: unknown): Record<string, unknown> {
  return { input_kind: INPUT_KIND_TASK_DISPATCH_CONFIRM, task_dispatch: taskDispatch };
}

describe("parseTaskDispatchConfirm", () => {
  it("reads colleagues and task fields", () => {
    const spec = parseTaskDispatchConfirm(
      item({
        colleagues: [{ user_uuid: "u-1", name: " Chen " }, { name: "li" }, { user_uuid: 3 }, "x"],
        title: " Release ",
        description: "d",
        due_at: DUE_AT,
        priority: 2,
        thread_id: "th1",
      }),
    );
    expect(spec).toEqual({
      colleagues: [
        { userUuid: "u-1", name: "Chen" },
        { userUuid: "", name: "li" },
      ],
      title: "Release",
      description: "d",
      acceptance: "",
      dueAt: DUE_AT,
      priority: 2,
      threadId: "th1",
    });
  });

  it("rejects missing title or colleagues and caps the list", () => {
    expect(parseTaskDispatchConfirm(item({ colleagues: [{ name: "a" }] }))).toBeNull();
    expect(parseTaskDispatchConfirm(item({ title: "t", colleagues: [] }))).toBeNull();
    expect(parseTaskDispatchConfirm(item(["t"]))).toBeNull();
    const many = Array.from({ length: TASK_DISPATCH_COLLEAGUES_MAX + 2 }, (_, i) => ({
      name: `n${i}`,
    }));
    const spec = parseTaskDispatchConfirm(item({ title: "t", colleagues: many, due_at: 1.5 }));
    expect(spec?.colleagues).toHaveLength(TASK_DISPATCH_COLLEAGUES_MAX);
    expect(spec?.dueAt).toBeNull();
  });
});

describe("dispatch receipts", () => {
  it("round-trips through free_text with sidecar key names", () => {
    const receipts = [
      { name: "Chen", issueId: "iss-1", result: DISPATCH_RESULT.DISPATCHED },
      { name: "Li", result: DISPATCH_RESULT.FAILED, code: "X" },
    ];
    const text = dispatchReceiptText(receipts);
    expect(JSON.parse(text)).toEqual([
      { name: "Chen", result: "dispatched", issue_id: "iss-1" },
      { name: "Li", result: "failed", code: "X" },
    ]);
    expect(parseDispatchReceipts(text)).toEqual(receipts);
  });

  it("treats garbage as no receipts and unknown results as failed", () => {
    expect(parseDispatchReceipts("nope")).toEqual([]);
    expect(parseDispatchReceipts(JSON.stringify([{ name: "A", result: "?" }]))).toEqual([
      { name: "A", result: DISPATCH_RESULT.FAILED },
    ]);
  });
});
