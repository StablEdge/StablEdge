import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentIntakeSuggestion } from "../../../generated/commands";
import type { AssigneeValue } from "../assigneeValue";
import { DISPATCH_FAILED_I18N_KEY } from "../colleague/constants";

const dispatchToColleague = vi.hoisted(() => vi.fn());
vi.mock("../colleague/createDispatch", () => ({ dispatchToColleague }));

const { dispatchAfterAccept, IntakeDispatchKept, intakeErrorKey } =
  await import("./acceptDispatch");

const DUE_AT = 1_795_100_000_000;
const COLLEAGUE = { userUuid: "u-chen", display: "Chen" };
const agent = { dueAt: DUE_AT } as AgentIntakeSuggestion;
const pickedColleague = { colleague: COLLEAGUE } as AssigneeValue;

afterEach(() => {
  vi.clearAllMocks();
});

describe("dispatchAfterAccept", () => {
  it("dispatches to the picked colleague with the agent due date, then opens the task", async () => {
    dispatchToColleague.mockResolvedValue(null);
    const onAccepted = vi.fn();
    await dispatchAfterAccept("iss-1", pickedColleague, agent, onAccepted);
    expect(dispatchToColleague).toHaveBeenCalledWith("iss-1", COLLEAGUE, DUE_AT);
    expect(onAccepted).toHaveBeenCalledWith("iss-1");
  });

  it("keeps the task and throws when the dispatch fails", async () => {
    const reason = new Error("nope");
    dispatchToColleague.mockResolvedValue(reason);
    const onAccepted = vi.fn();
    const run = dispatchAfterAccept("iss-1", pickedColleague, null, onAccepted);
    await expect(run).rejects.toBeInstanceOf(IntakeDispatchKept);
    await run.catch((error: InstanceType<typeof IntakeDispatchKept>) => {
      expect(error.issueId).toBe("iss-1");
      expect(error.reason).toBe(reason);
    });
    expect(dispatchToColleague).toHaveBeenCalledWith("iss-1", COLLEAGUE, null);
    expect(onAccepted).not.toHaveBeenCalled();
  });

  it("opens the task directly when no colleague was picked", async () => {
    const onAccepted = vi.fn();
    await dispatchAfterAccept("iss-1", {} as AssigneeValue, agent, onAccepted);
    await dispatchAfterAccept(null, pickedColleague, agent, onAccepted);
    expect(dispatchToColleague).not.toHaveBeenCalled();
    expect(onAccepted).toHaveBeenCalledTimes(1);
  });
});

describe("intakeErrorKey", () => {
  it("uses the colleague dispatch wording for a kept task", () => {
    const key = intakeErrorKey(new IntakeDispatchKept("iss-1", new Error("x")));
    expect(Object.values(DISPATCH_FAILED_I18N_KEY)).toContain(key);
    expect(intakeErrorKey(new Error("x"))).not.toBe(key);
  });
});
