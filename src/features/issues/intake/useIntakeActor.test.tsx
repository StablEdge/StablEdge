import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import type { ColleagueBrief } from "../../../components/Chat/colleagueMentions";

const fetchColleagueList = vi.hoisted(() => vi.fn());
vi.mock("../../../components/Chat/colleagueMentions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../components/Chat/colleagueMentions")>()),
  fetchColleagueList,
}));

import type { IntakeItem } from "../../../generated/commands";
import { intakeItem } from "./intakeTestFixtures";
import { intakeActorView, resetIntakeActorDirectory, useIntakeActor } from "./useIntakeActor";

const UUID = "0f9a6c1e-3a2b-4c5d";
const LI: ColleagueBrief = {
  user_uuid: UUID,
  company_user_uuid: "c-1",
  username: "liming",
  real_name: "李明",
  department_name: "产品部",
};
const t = (key: string) => key;

function Probe({ item }: { item: IntakeItem }) {
  const actor = useIntakeActor(item);
  return (
    <span data-testid="actor">
      {actor.name}|{actor.org ?? ""}
    </span>
  );
}

describe("发起人名字与组织", () => {
  beforeEach(() => {
    fetchColleagueList.mockReset();
    resetIntakeActorDirectory();
  });

  it("纯逻辑：查到同事时取名字与部门，宿主显示名优先", () => {
    const colleague = intakeItem({ source: "colleague", actor: UUID });
    expect(intakeActorView(colleague, t, LI)).toEqual({ name: "李明", org: "产品部" });
    const named = intakeItem({ source: "colleague", actor: UUID, actorDisplay: "小李" });
    expect(intakeActorView(named, t, LI)).toEqual({ name: "小李", org: "产品部" });
    expect(intakeActorView(colleague, t, null)).toEqual({
      name: "issues.intake.actorFallback.colleague",
      org: null,
    });
  });

  it("同事来源按 uuid 在同事目录里解析出名字与组织", async () => {
    fetchColleagueList.mockResolvedValue({ status: "ok", items: [LI], truncated: false });
    render(<Probe item={intakeItem({ source: "colleague", actor: UUID })} />);
    await waitFor(() => expect(screen.getByTestId("actor").textContent).toBe("李明|产品部"));
  });

  it("目录查不到或不可用时回退到 actorFallback，不显示裸 uuid", async () => {
    fetchColleagueList.mockResolvedValue({ status: "unavailable" });
    render(<Probe item={intakeItem({ source: "colleague", actor: UUID })} />);
    await waitFor(() => expect(fetchColleagueList).toHaveBeenCalled());
    const text = screen.getByTestId("actor").textContent ?? "";
    expect(text).toMatch(/issues\.intake\.actorFallback\.colleague|同事/);
    expect(text).not.toContain(UUID);
  });

  it("非同事来源不查目录：GitHub 显示 login", () => {
    render(<Probe item={intakeItem()} />);
    expect(screen.getByTestId("actor").textContent).toBe("octocat|");
    expect(fetchColleagueList).not.toHaveBeenCalled();
  });
});
