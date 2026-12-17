/**
 * Q301：接单回执（已接入的待接入）发送失败后，在待接入详情里能手动重试；处理中按钮禁用，
 * 连点只发一次命令。宿主把接单回执也放进 `replyState` / `replyEffectId`（`intake/store.rs`）。
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { initI18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope-1",
}));

import { IntakeDetail } from "./IntakeDetail";
import { useIntakeStore } from "./intakeStore";
import { intakeItem, intakeListing } from "./intakeTestFixtures";

const EFFECT = "fx-receipt";
const RETRY = /重试回复/;
const FAILED_RECEIPT = intakeItem({
  state: "accepted",
  issueId: "iss-1",
  decidedBy: "self",
  replyState: "failed",
  replyAttempts: 1,
  replyEffectId: EFFECT,
});
const RECEIPTS = [
  { id: "r1", effectId: EFFECT, at: 1, outcome: "queued", attempt: 0, detail: "" },
  { id: "r2", effectId: EFFECT, at: 2, outcome: "failed", attempt: 1, detail: "没连账号" },
];

const retryCalls = () =>
  invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.ISSUE_INTAKE_REPLY_RETRY);

describe("intake receipt manual retry (Q301)", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    invokeCmd.mockReset();
    useIntakeStore.setState(useIntakeStore.getInitialState(), true);
  });

  it("shows the failed receipt with its reason and a retry that is disabled while running", async () => {
    let release: () => void = () => undefined;
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_INTAKE_RECEIPTS) return RECEIPTS;
      if (cmd === CMD.ISSUE_INTAKE_LIST) return intakeListing([FAILED_RECEIPT]);
      if (cmd === CMD.ISSUE_INTAKE_REPLY_RETRY) {
        await new Promise<void>((resolve) => (release = resolve));
        return { ...FAILED_RECEIPT, replyState: "pending", replyAttempts: 0 };
      }
      return null;
    });
    render(<IntakeDetail item={FAILED_RECEIPT} onAccepted={() => undefined} />);
    expect(await screen.findByText(/没连账号/)).toBeTruthy();
    const button = screen.getByRole("button", { name: RETRY }) as HTMLButtonElement;
    fireEvent.click(button);
    await waitFor(() => expect(button.disabled).toBe(true));
    fireEvent.click(button);
    expect(retryCalls()).toHaveLength(1);
    expect(retryCalls()[0]?.[1]).toMatchObject({ effectId: EFFECT, scopeToken: "scope-1" });
    release();
    await waitFor(() => expect(button.disabled).toBe(false));
  });

  it("the store sends one retry for concurrent calls on the same reply", async () => {
    let release: () => void = () => undefined;
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_INTAKE_REPLY_RETRY) {
        await new Promise<void>((resolve) => (release = resolve));
        return { ...FAILED_RECEIPT, replyState: "pending" };
      }
      if (cmd === CMD.ISSUE_INTAKE_LIST) return intakeListing([FAILED_RECEIPT]);
      if (cmd === CMD.ISSUE_INTAKE_RECEIPTS) return RECEIPTS;
      return null;
    });
    const first = useIntakeStore.getState().retryReply(EFFECT);
    const second = useIntakeStore.getState().retryReply(EFFECT);
    await second;
    await waitFor(() => expect(retryCalls()).toHaveLength(1));
    release();
    await first;
    expect(retryCalls()).toHaveLength(1);
  });

  it("offers no retry while the receipt is pending or being sent", async () => {
    invokeCmd.mockImplementation(async (cmd: string) =>
      cmd === CMD.ISSUE_INTAKE_RECEIPTS ? RECEIPTS.slice(0, 1) : null,
    );
    const pending = { ...FAILED_RECEIPT, replyState: "pending" as const };
    const { unmount } = render(<IntakeDetail item={pending} onAccepted={() => undefined} />);
    expect(await screen.findByTestId("intake-receipts")).toBeTruthy();
    expect(screen.queryByRole("button", { name: RETRY })).toBeNull();
    unmount();
    const claimed = { ...FAILED_RECEIPT, replyState: "claimed" as const };
    render(<IntakeDetail item={claimed} onAccepted={() => undefined} />);
    expect(await screen.findByTestId("intake-receipts")).toBeTruthy();
    expect(screen.queryByRole("button", { name: RETRY })).toBeNull();
  });
});
