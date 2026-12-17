import { afterEach, describe, expect, it, vi } from "vitest";
import { ACTOR_MODE, LEAD_ACTOR } from "./officeDirectorTypes";
import { OfficeDirector } from "./officeDirector";
import { ROLE_MOOD } from "./roleMood";

afterEach(() => {
  vi.useRealTimers();
});

function input(patch: {
  members?: Array<{
    id: string;
    seatX?: number;
    row?: number;
    mode?: (typeof ACTOR_MODE)[keyof typeof ACTOR_MODE];
    workMood?: (typeof ROLE_MOOD)[keyof typeof ROLE_MOOD];
  }>;
  leadBusy?: boolean | null;
  consults?: Array<{ asker: string; peer: string }>;
  events?: Array<{ id: string; kind: "assign" | "steer" | "askLead"; member: string }>;
}) {
  return {
    members: (patch.members ?? []).map((member) => ({
      id: member.id,
      seatX: member.seatX ?? 100,
      row: member.row ?? 0,
      mode: member.mode ?? ACTOR_MODE.IDLE,
      workMood: member.workMood ?? ROLE_MOOD.FOCUSED,
    })),
    leadBusy: patch.leadBusy ?? false,
    consults: patch.consults ?? [],
    events: patch.events ?? [],
  };
}

describe("OfficeDirector", () => {
  it("关掉动态时人立刻坐在工位上，闲着也有表情", async () => {
    const director = new OfficeDirector(false, () => 0);
    director.update(
      input({
        members: [{ id: "w", mode: ACTOR_MODE.WORKING, workMood: ROLE_MOOD.THINKING }],
        leadBusy: true,
      }),
    );
    await Promise.resolve();
    const snap = director.getSnapshot();
    expect(snap.w?.seated).toBe(true);
    expect(snap.w?.look.mood).toBe(ROLE_MOOD.THINKING);
    expect(snap[LEAD_ACTOR]?.seated).toBe(true);
    director.dispose();
  });

  it("晕倒时趴在桌上；打开时已有的派活消息不重演", async () => {
    vi.useFakeTimers();
    const director = new OfficeDirector(false, () => 0);
    director.update(
      input({
        members: [{ id: "w", mode: ACTOR_MODE.FAINT }],
        events: [{ id: "old", kind: "assign", member: "w" }],
      }),
    );
    await Promise.resolve();
    expect(director.getSnapshot().w?.look.faint).toBe(true);
    expect(director.getSnapshot().w?.bubble).toBeUndefined();
    director.update(
      input({
        members: [{ id: "w", mode: ACTOR_MODE.IDLE }],
        events: [
          { id: "old", kind: "assign", member: "w" },
          { id: "new", kind: "assign", member: "w" },
        ],
      }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(director.getSnapshot()[LEAD_ACTOR]?.bubble).toBe("task");
    expect(director.getSnapshot().w?.bubble).toBe("ok");
    director.dispose();
  });

  it("后排问同事只冒气泡，不离开座位", async () => {
    const director = new OfficeDirector(false, () => 0);
    director.update(
      input({
        members: [
          { id: "a", row: 1, mode: ACTOR_MODE.WORKING },
          { id: "b", row: 1, seatX: 250, mode: ACTOR_MODE.WORKING },
        ],
        consults: [{ asker: "a", peer: "b" }],
      }),
    );
    await Promise.resolve();
    const snap = director.getSnapshot();
    expect(snap.a?.seated).toBe(true);
    expect(snap.a?.bubble).toBe("ask");
    expect(snap.b?.bubble).toBe("reply");
    director.dispose();
  });
});
