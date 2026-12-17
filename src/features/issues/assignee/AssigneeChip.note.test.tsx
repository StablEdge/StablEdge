/**
 * 负责人 chip 的派任务小字（用户 11-16 定）：我派给同事、还在等对方接受时写「待接受」；被拒绝后负责人
 * 已改回我自己，写「{{name}} 已拒绝」；和「已离开企业」同一位置、同一样式，两样都有时只写「已离开企业」。
 */
import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import { initI18n } from "../../../i18n";
import type { AssigneeValue } from "../assigneeValue";
import { sentChipNote, type AssigneeChipNote } from "../colleague/assignerStatus";
import { assignedOutIssue } from "../colleague/receivedTestFixtures";
import { AssigneeChip } from "./AssigneeChip";

const SELF: AssigneeValue = {
  assignee: "self",
  assigneeThread: "",
  reviewer: "human",
  reviewerThread: "",
};
const COLLEAGUE: AssigneeValue = { ...SELF, colleague: { userUuid: "alice", display: "Alice" } };

function chip(value: AssigneeValue, chipNote: AssigneeChipNote | null, colleagueLeft = false) {
  render(
    <AssigneeChip
      chipRef={null}
      referenceProps={{}}
      value={value}
      threads={[]}
      open={false}
      disabled={false}
      showLabel
      colleagueLeft={colleagueLeft}
      chipNote={chipNote}
    />,
  );
  return screen.getByTestId("assignee-chip");
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("负责人 chip 的派任务小字", () => {
  it("等同事接受：名字后面写「待接受」，无障碍名也带上", () => {
    const node = chip(COLLEAGUE, sentChipNote(assignedOutIssue("pending")));
    expect(screen.getByTestId("assignee-chip-note").textContent).toBe("待接受");
    expect(node.getAttribute("aria-label")).toBe("负责 Alice 待接受");
  });

  it("被拒绝、回到我手上：写「Alice 已拒绝」", () => {
    const issue = { ...assignedOutIssue("declined"), assigneeKind: "self" as const };
    const node = chip(SELF, sentChipNote(issue));
    expect(screen.getByTestId("assignee-chip-note").textContent).toBe("Alice 已拒绝");
    expect(node.getAttribute("aria-label")).toContain("Alice 已拒绝");
  });

  it("同事已接受：不写小字", () => {
    chip(COLLEAGUE, sentChipNote(assignedOutIssue("accepted")));
    expect(screen.queryByTestId("assignee-chip-note")).toBeNull();
  });

  it("同事已离开企业：只写「已离开企业」，不叠派任务小字", () => {
    chip(COLLEAGUE, sentChipNote(assignedOutIssue("pending")), true);
    expect(screen.getByTestId("assignee-colleague-left").textContent).toBe("已离开企业");
    expect(screen.queryByTestId("assignee-chip-note")).toBeNull();
  });
});
