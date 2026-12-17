// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkerPolicyGrantDialog, type PendingPolicy } from "./WorkerPolicyGrantDialog";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));

const UNSIGNED = "pluginWorkers.policy.unsignedWarning";
const ACK = "pluginWorkers.policy.unrestrictedAcknowledgementPlugin";
const GRANT_AND_RUN = "pluginWorkers.policy.grantAndRun";

const BASE: PendingPolicy = {
  pluginId: "com.example.pc",
  workerId: "main",
  policy: "unrestricted",
};

function renderDialog(pending: PendingPolicy) {
  const onConfirm = vi.fn();
  render(
    <WorkerPolicyGrantDialog
      pending={pending}
      confirming={false}
      onCancel={vi.fn()}
      onConfirm={onConfirm}
    />,
  );
  return { onConfirm };
}

afterEach(cleanup);

describe("WorkerPolicyGrantDialog", () => {
  it("shows the plugin display name and keeps the raw ids in the details", () => {
    renderDialog({ ...BASE, subject: { name: "电脑控制", unverified: false } });
    expect(screen.getByText("电脑控制")).toBeTruthy();
    expect(screen.getByText("pluginWorkers.policy.runModeUnrestricted")).toBeTruthy();
    expect(screen.getByText("com.example.pc")).toBeTruthy();
    expect(screen.getByText("main")).toBeTruthy();
  });

  it("keeps the confirm button disabled until the acknowledgement is ticked", () => {
    const { onConfirm } = renderDialog(BASE);
    const button = screen.getByRole("button", { name: GRANT_AND_RUN }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText(ACK));
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("warns about the unverifiable source only when the plugin is unverified", () => {
    renderDialog({ ...BASE, subject: { name: "电脑控制", unverified: false } });
    expect(screen.queryByText(UNSIGNED)).toBeNull();
    cleanup();
    renderDialog({ ...BASE, subject: { name: "Demo", unverified: true } });
    expect(screen.getByText(UNSIGNED)).toBeTruthy();
    cleanup();
    // 没有插件身份时无从核实，按未签名提示。
    renderDialog(BASE);
    expect(screen.getByText(UNSIGNED)).toBeTruthy();
  });

  it("does not carry a tick over to the next worker", () => {
    const view = render(
      <WorkerPolicyGrantDialog
        pending={BASE}
        confirming={false}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByLabelText(ACK));
    view.rerender(
      <WorkerPolicyGrantDialog
        pending={{ ...BASE, workerId: "second" }}
        confirming={false}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    const button = screen.getByRole("button", { name: GRANT_AND_RUN }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });
});
