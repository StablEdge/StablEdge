import { describe, expect, it } from "vitest";
import type { AssigneeValue } from "../assigneeValue";
import { EXTERNAL_HANDOFF_CAP } from "./constants";
import {
  clampTier,
  handoffPicker,
  intakeTierCap,
  lowerTier,
  pickedAgent,
  showsHandoffCap,
} from "./handoffLogic";
import { tiersUpTo } from "./intakeLogic";
import { agentIntakeItem, intakeItem } from "./intakeTestFixtures";

const NEW_THREAD: AssigneeValue = { ...handoffPicker(), assignee: "newThread" };
const EXISTING: AssigneeValue = {
  ...handoffPicker(),
  assignee: "existingThread",
  assigneeThread: "t",
};

describe("handoff logic", () => {
  it("defaults external sources to self with a human reviewer", () => {
    expect(handoffPicker()).toEqual({
      assignee: "self",
      assigneeThread: "",
      reviewer: "human",
      reviewerThread: "",
    });
    expect(pickedAgent(handoffPicker())).toBe(false);
    expect(pickedAgent(null)).toBe(false);
    expect(pickedAgent(NEW_THREAD)).toBe(true);
    expect(pickedAgent(EXISTING)).toBe(true);
  });

  it("caps external handoffs at local edits only when an agent is picked", () => {
    const item = intakeItem({ capTier: "commit" });
    expect(intakeTierCap(item, handoffPicker())).toBe("commit");
    expect(intakeTierCap(item, NEW_THREAD)).toBe(EXTERNAL_HANDOFF_CAP);
    expect(tiersUpTo(intakeTierCap(item, EXISTING))).toEqual(["read_only", "local_edit"]);
    expect(intakeTierCap(intakeItem({ capTier: "read_only" }), NEW_THREAD)).toBe("read_only");
  });

  it("leaves agent todos alone", () => {
    const agent = agentIntakeItem();
    expect(intakeTierCap(agent, NEW_THREAD)).toBe(agent.capTier);
    expect(showsHandoffCap(agent, NEW_THREAD)).toBe(false);
  });

  it("shows the cap hint only for external sources handed to an agent", () => {
    const item = intakeItem();
    expect(showsHandoffCap(item, NEW_THREAD)).toBe(true);
    expect(showsHandoffCap(item, handoffPicker())).toBe(false);
    expect(showsHandoffCap(item, null)).toBe(false);
  });

  it("picks the lower tier and clamps into the offered range", () => {
    expect(lowerTier("commit", "local_edit")).toBe("local_edit");
    expect(lowerTier("read_only", "local_edit")).toBe("read_only");
    expect(clampTier("commit", ["read_only", "local_edit"])).toBe("local_edit");
    expect(clampTier("read_only", ["read_only", "local_edit"])).toBe("read_only");
    expect(clampTier("commit", [])).toBe("commit");
  });
});
