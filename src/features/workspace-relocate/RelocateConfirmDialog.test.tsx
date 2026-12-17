import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { WorkspaceReconcilePlan } from "../../generated/commands";
import { RelocateConfirmDialog } from "./RelocateConfirmDialog";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key}|${JSON.stringify(options)}` : key,
  }),
}));

const TARGET = {
  uuid: "ws-a",
  name: "Alpha",
  kind: "local",
  path: "D:/old/alpha",
  pathExists: false,
  archivedAt: null,
  threadCount: 4,
};

function plan(overrides: Partial<WorkspaceReconcilePlan> = {}): WorkspaceReconcilePlan {
  return {
    action: "move",
    canonicalPath: "D:/new/alpha",
    requestedName: null,
    existingNames: [],
    markerUuid: "ws-a",
    proposedUuid: "ws-a",
    sourceUuid: "ws-a",
    boundThreadCount: 0,
    orphanThreadCount: 4,
    requiresConfirmation: true,
    conflictUuids: [],
    relocateUuid: "ws-a",
    markerStatus: "match",
    target: TARGET,
    ...overrides,
  };
}

function renderDialog(p: WorkspaceReconcilePlan, busy = false) {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  render(
    <RelocateConfirmDialog
      name="Alpha"
      plan={p}
      busy={busy}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />,
  );
  return { onConfirm, onCancel };
}

describe("RelocateConfirmDialog", () => {
  it("显示原位置 → 新位置与对话数；标识一致、原位置不在时没有额外提示", () => {
    const { onConfirm } = renderDialog(plan());
    expect(screen.getByTestId("relocate-old-path").textContent).toBe("D:/old/alpha");
    expect(screen.getByTestId("relocate-new-path").textContent).toBe("D:/new/alpha");
    expect(screen.getByText('relocate.threads|{"count":4}')).toBeTruthy();
    expect(screen.queryByTestId("relocate-marker-warning")).toBeNull();
    expect(screen.queryByTestId("relocate-old-exists")).toBeNull();
    fireEvent.click(screen.getByTestId("relocate-confirm-button"));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("没有标识 / 标识损坏时强提示", () => {
    renderDialog(plan({ markerStatus: "missing" }));
    expect(screen.getByTestId("relocate-marker-warning").textContent).toBe(
      "relocate.markerMissing",
    );
  });

  it("标识损坏时强提示另一句", () => {
    renderDialog(plan({ markerStatus: "invalid" }));
    expect(screen.getByTestId("relocate-marker-warning").textContent).toBe(
      "relocate.markerInvalid",
    );
  });

  it("原位置还在时提示一句", () => {
    renderDialog(plan({ target: { ...TARGET, pathExists: true } }));
    expect(screen.getByTestId("relocate-old-exists")).toBeTruthy();
  });

  it("进行中按钮置灰", () => {
    renderDialog(plan(), true);
    expect(screen.getByTestId("relocate-confirm-button")).toBeDisabled();
  });
});
