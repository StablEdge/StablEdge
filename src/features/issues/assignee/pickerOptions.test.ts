import { describe, expect, it } from "vitest";
import type { AssigneeValue } from "../assigneeValue";
import { dateInputValue, dueAtFromDateInput, dueAtInDays } from "./dueOptions";
import {
  applyAssigneeOption,
  applyReviewerOption,
  assigneeOptionId,
  colleagueOptions,
  moveIndex,
  orderByGroups,
  reviewerOptionId,
  shownGroups,
  threadOptions,
  visibleOptions,
  type PickerOption,
} from "./pickerOptions";

const BASE: AssigneeValue = {
  assignee: "newThread",
  assigneeThread: "",
  reviewer: "human",
  reviewerThread: "",
};
const THREADS = [
  { id: "a", title: "文档助手" },
  { id: "b", title: "桌面端专员" },
  { id: "c", title: "Release notes" },
];

describe("pickerOptions", () => {
  it("filters by query case-insensitively and caps existing threads when not searching", () => {
    const options = threadOptions(THREADS, "已有对话");
    expect(visibleOptions(options, "release").map((o) => o.label)).toEqual(["Release notes"]);
    expect(visibleOptions(options, "", 2)).toHaveLength(2);
    expect(visibleOptions(options, "不存在")).toEqual([]);
  });

  it("excludes given threads", () => {
    expect(threadOptions(THREADS, "", ["b"]).map((o) => o.id)).toEqual(["thread:a", "thread:c"]);
  });

  it("orders options by group order and hides empty groups without empty text", () => {
    const options: PickerOption[] = [
      { id: "self", group: "self", label: "我自己" },
      { id: "new-thread", group: "agent", label: "新开" },
    ];
    const groups = [
      { key: "agent" as const, title: "Agent" },
      { key: "self" as const, title: "我" },
      { key: "colleague" as const, title: "同事" },
    ];
    expect(orderByGroups(options, groups).map((o) => o.id)).toEqual(["new-thread", "self"]);
    expect(shownGroups(groups, options).map((g) => g.key)).toEqual(["agent", "self"]);
    expect(
      shownGroups([...groups.slice(0, 2), { ...groups[2]!, emptyText: "空" }], options),
    ).toHaveLength(3);
  });

  it("moves the highlight with wrap-around", () => {
    expect(moveIndex(-1, 1, 3)).toBe(0);
    expect(moveIndex(-1, -1, 3)).toBe(2);
    expect(moveIndex(2, 1, 3)).toBe(0);
    expect(moveIndex(0, -1, 3)).toBe(2);
    expect(moveIndex(0, 1, 0)).toBe(-1);
  });

  it("maps assignee options to and from the value", () => {
    expect(assigneeOptionId(BASE)).toBe("new-thread");
    const existing = applyAssigneeOption(
      { ...BASE, reviewer: "agent", reviewerThread: "a" },
      "thread:a",
    );
    expect(existing).toMatchObject({
      assignee: "existingThread",
      assigneeThread: "a",
      reviewerThread: "",
    });
    expect(assigneeOptionId(existing)).toBe("thread:a");
    expect(applyAssigneeOption(existing, "self")).toMatchObject({
      assignee: "self",
      assigneeThread: "",
    });
    expect(assigneeOptionId({ ...BASE, assignee: "existingThread" })).toBeNull();
  });

  it("maps colleague options and clears the colleague when self is picked", () => {
    const options = colleagueOptions([
      { userUuid: "u-2", display: "Bob" },
      { userUuid: "", display: "无 id" },
    ]);
    expect(options).toEqual([
      { id: "colleague:u-2", group: "colleague", label: "Bob", limited: true },
    ]);
    const picked = applyAssigneeOption(
      { ...BASE, reviewer: "agent", reviewerThread: "a" },
      "colleague:u-2",
      options,
    );
    expect(picked).toMatchObject({
      assignee: "self",
      reviewer: "human",
      reviewerThread: "",
      colleague: { userUuid: "u-2", display: "Bob" },
    });
    expect(assigneeOptionId(picked)).toBe("colleague:u-2");
    expect(applyAssigneeOption(BASE, "colleague:u-404", options)).toBe(BASE);
    const self = applyAssigneeOption(picked, "self", options);
    expect(self.colleague).toBeNull();
    expect(assigneeOptionId(self)).toBe("self");
  });

  it("maps reviewer options to and from the value", () => {
    expect(reviewerOptionId(BASE)).toBe("human");
    const agent = applyReviewerOption(BASE, "thread:b");
    expect(agent).toMatchObject({ reviewer: "agent", reviewerThread: "b" });
    expect(applyReviewerOption(agent, "human")).toMatchObject({
      reviewer: "human",
      reviewerThread: "",
    });
  });
});

describe("dueOptions", () => {
  const now = new Date(2026, 10, 4, 9, 30).getTime();

  it("puts quick picks on the default hour of the target day", () => {
    expect(dueAtInDays(0, now)).toBe(new Date(2026, 10, 4, 18, 0).getTime());
    expect(dueAtInDays(7, now)).toBe(new Date(2026, 10, 11, 18, 0).getTime());
  });

  it("round-trips the native date input value and rejects invalid dates", () => {
    const due = dueAtFromDateInput("2026-11-12");
    expect(due).toBe(new Date(2026, 10, 12, 18, 0).getTime());
    expect(dateInputValue(due)).toBe("2026-11-12");
    expect(dateInputValue(null)).toBe("");
    expect(dueAtFromDateInput("")).toBeNull();
    expect(dueAtFromDateInput("2026-02-31")).toBeNull();
  });
});
