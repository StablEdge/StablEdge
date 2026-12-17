import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useIntakeStore } from "../issues/intake/intakeStore";
import { intakeItem, intakeListing } from "../issues/intake/intakeTestFixtures";
import { STRIP_TEST_ID } from "./colleague-strip/stripConstants";
import { useColleagueStripStore } from "./colleague-strip/stripStore";
import { arrangeStrip, osEntryAt, STRIP_THREAD } from "./colleague-strip/stripTestFixtures";
import { ThreadComposerNotice } from "./ThreadComposerNotice";
import {
  parseProjectInstructionSkip,
  useProjectInstructionNoticeStore,
} from "./projectInstructionNotice";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { name?: string }) => (opts?.name ? `${key}:${opts.name}` : key),
  }),
}));
vi.mock("../quota-extension", () => ({
  BudgetExtensionEntry: () => null,
  QuotaRefreshButton: () => null,
}));
// 「待确认」条换成占位：这里只验它已经不在提示区里（12-09 起改成停靠条里的胶囊）。
vi.mock("./master-slave/question/PendingDecisionStrip", () => ({
  PendingDecisionStrip: () => <div data-testid="pending-decision-strip" />,
}));

// 每例开始前（界面还没挂上）把同事提示条用到的状态清回初始，默认没有任何条目。
beforeEach(() => {
  arrangeStrip({ segments: [] });
});

afterEach(() => {
  useProjectInstructionNoticeStore.setState({ byThread: {} });
});

describe("ThreadComposerNotice colleague strip", () => {
  it("shows the colleague strip and no longer renders a separate pending-decision strip", () => {
    arrangeStrip({ os: [osEntryAt("q-1", 1)] });
    render(<ThreadComposerNotice threadId={STRIP_THREAD} blockReason={null} />);

    expect(screen.getByTestId(STRIP_TEST_ID.ROOT)).toBeTruthy();
    expect(screen.queryByTestId("pending-decision-strip")).toBeNull();
  });

  it("hides the strip when quota is exhausted but still records the intake baseline", () => {
    arrangeStrip({ os: [osEntryAt("q-1", 1)] });
    render(<ThreadComposerNotice threadId={STRIP_THREAD} blockReason="quota_exhausted" />);
    expect(screen.queryByTestId(STRIP_TEST_ID.ROOT)).toBeNull();
    expect(useColleagueStripStore.getState().intakeBaseline).toBeNull();

    act(() => {
      useIntakeStore.setState({ listing: intakeListing([intakeItem({ id: "in-old" })]) });
    });
    expect([...(useColleagueStripStore.getState().intakeBaseline ?? [])]).toEqual(["in-old"]);
  });

  it("records the intake baseline on a blank new conversation too", () => {
    arrangeStrip();
    render(<ThreadComposerNotice threadId={null} blockReason={null} />);
    act(() => {
      useIntakeStore.setState({ listing: intakeListing([]) });
    });
    expect(useColleagueStripStore.getState().intakeBaseline?.size).toBe(0);
  });
});

describe("ThreadComposerNotice project instruction skips", () => {
  it("tells the user AGENTS.md was skipped and why, until dismissed", () => {
    const store = useProjectInstructionNoticeStore.getState();
    store.report(
      "t1",
      parseProjectInstructionSkip({
        reason: "file_too_large",
        detail: "AGENTS.md exceeds 32768 bytes",
      }),
    );
    store.report(
      "t1",
      parseProjectInstructionSkip({
        reason: "file_too_large",
        detail: "AGENTS.md exceeds 32768 bytes",
      }),
    );
    render(<ThreadComposerNotice threadId="t1" blockReason={null} />);

    const notice = screen.getByTestId("project-instructions-skipped");
    expect(notice).toHaveTextContent("projectInstructions.skipped.file_too_large");
    expect(screen.getAllByTitle("AGENTS.md exceeds 32768 bytes")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "errors.actions.dismiss" }));
    expect(screen.queryByTestId("project-instructions-skipped")).toBeNull();
  });

  it("maps unknown reasons to the generic unavailable text", () => {
    expect(parseProjectInstructionSkip({ reason: "brand_new", detail: 3 })).toEqual({
      reason: "unavailable",
      detail: "",
    });
  });
});
