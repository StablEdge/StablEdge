import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CMD } from "../../../platform/commands";
import { EVENT } from "../../../platform/events";

const mocks = vi.hoisted(() => ({ invokeCmd: vi.fn(), emitUiEvent: vi.fn() }));
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: mocks.invokeCmd,
}));
vi.mock("../../../platform/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/emit")>()),
  emitUiEvent: mocks.emitUiEvent,
}));
vi.mock("../../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope-1",
}));

import { IntakeJudgeFailure } from "./IntakeJudgeFailure";
import { useIntakeStore } from "./intakeStore";
import { intakeItem, intakeListing } from "./intakeTestFixtures";

const RETRY = /issues\.intake\.judgeFailure\.retry|重试研判/;
const SETTINGS = /issues\.intake\.judgeFailure\.openSettings|去选模型/;

function failed(code: string | null, state: "pending" | "rejected" = "pending") {
  return intakeItem({ judgeState: "failed", judgeErrorCode: code, state });
}

describe("IntakeJudgeFailure（F5）", () => {
  beforeEach(() => {
    mocks.invokeCmd.mockReset();
    mocks.emitUiEvent.mockReset();
    mocks.emitUiEvent.mockResolvedValue(undefined);
    useIntakeStore.setState(useIntakeStore.getInitialState(), true);
  });

  it("没失败时什么都不画", () => {
    const { container } = render(<IntakeJudgeFailure item={intakeItem()} />);
    expect(container.firstChild).toBeNull();
  });

  it("连不上模型服务：写原因、说明不影响接入、给重试，点重试走 JUDGE_RETRY", async () => {
    const item = failed("INTAKE_JUDGE_UPSTREAM");
    mocks.invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_INTAKE_JUDGE_RETRY) return { ...item, judgeState: "pending" };
      if (cmd === CMD.ISSUE_INTAKE_LIST) return intakeListing([item]);
      return null;
    });
    render(<IntakeJudgeFailure item={item} />);
    const card = screen.getByTestId("intake-judge-failure");
    expect(card.textContent).toMatch(/issues\.intake\.judgeFailure\.upstream|连不上模型服务/);
    // 原断言匹配「不影响接入」；用户 11-19 定「接入」统一改「接受」，只换了这个词。
    expect(card.textContent).toMatch(/issues\.intake\.judgeFailure\.notBlocking|不影响接受/);
    expect(screen.queryByRole("button", { name: SETTINGS })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: RETRY }));
    await waitFor(() =>
      expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.ISSUE_INTAKE_JUDGE_RETRY, {
        id: "in-1",
        scopeToken: "scope-1",
      }),
    );
  });

  it("没选模型：「去选模型」排在「重试研判」前，打开设置的模型页", () => {
    render(<IntakeJudgeFailure item={failed("INTAKE_JUDGE_NO_MODEL")} />);
    expect(screen.getByTestId("intake-judge-failure").textContent).toMatch(
      /issues\.intake\.judgeFailure\.noModel|未配置可用模型/,
    );
    const labels = screen.getAllByRole("button").map((b) => b.textContent ?? "");
    expect(labels.findIndex((l) => SETTINGS.test(l))).toBeLessThan(
      labels.findIndex((l) => RETRY.test(l)),
    );
    fireEvent.click(screen.getByRole("button", { name: SETTINGS }));
    expect(mocks.emitUiEvent).toHaveBeenCalledWith(EVENT.UI.OPEN_SETTINGS, {
      tab: "agent.model",
    });
  });

  it("宿主拒绝重试时就地显示错误", async () => {
    mocks.invokeCmd.mockRejectedValue({ code: "ISSUE_INTAKE_NOT_PENDING", message: "no" });
    render(<IntakeJudgeFailure item={failed("INTAKE_JUDGE_BAD_OUTPUT")} />);
    expect(screen.getByTestId("intake-judge-failure").textContent).toMatch(
      /issues\.intake\.judge\.failed|研判失败/,
    );
    fireEvent.click(screen.getByRole("button", { name: RETRY }));
    expect(await screen.findByRole("alert")).toBeTruthy();
  });

  it("已处理的记录不给重试", () => {
    render(<IntakeJudgeFailure item={failed("INTAKE_JUDGE_UPSTREAM", "rejected")} />);
    expect(screen.queryByRole("button", { name: RETRY })).toBeNull();
  });
});
