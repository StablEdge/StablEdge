// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkerAuditRecord } from "../../platform/pluginWorkers";
import {
  STUDIO_PREVIEW_CONFIRM_METHOD,
  STUDIO_PREVIEW_CONFIRM_PLUGIN_ID,
  STUDIO_PREVIEW_CONFIRM_ROWS_KEPT,
  STUDIO_PREVIEW_CONFIRM_STATUS,
  STUDIO_PREVIEW_PC_CONTROL_WINDOW_MINUTES,
  WORKER_AUDIT_LAYER,
} from "../plugin-studio/studioPreviewConstants";

const { listWorkerAudits } = vi.hoisted(() => ({ listWorkerAudits: vi.fn() }));

vi.mock("../../platform/pluginWorkers", () => ({ listWorkerAudits }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key}:${JSON.stringify(options)}` : key,
    i18n: { language: "zh-CN" },
  }),
}));

import {
  StudioPreviewConfirmRecords,
  listStudioPreviewConfirmations,
} from "./StudioPreviewConfirmRecords";

function confirmRow(overrides: Partial<WorkerAuditRecord> = {}): WorkerAuditRecord {
  return {
    audit_id: "a1",
    request_id: "r1",
    plugin_id: STUDIO_PREVIEW_CONFIRM_PLUGIN_ID,
    plugin_version: "0.3.0",
    worker_id: "local-sync",
    worker_instance_id: null,
    service_id: null,
    layer: WORKER_AUDIT_LAYER.STUDIO_PREVIEW_CONFIRM,
    method: STUDIO_PREVIEW_CONFIRM_METHOD,
    policy: "unrestricted",
    status: STUDIO_PREVIEW_CONFIRM_STATUS.ALLOWED,
    error_code: null,
    duration_ms: 0,
    created_at: 1_700_000_000_000,
    ...overrides,
  };
}

const pcWindow = JSON.stringify({ minutes: STUDIO_PREVIEW_PC_CONTROL_WINDOW_MINUTES });

describe("listStudioPreviewConfirmations", () => {
  beforeEach(() => listWorkerAudits.mockReset());

  it("reads the confirm reserved id up to the host cap, keeping confirm rows", async () => {
    const kept = confirmRow();
    const stray = confirmRow({ audit_id: "a2", layer: WORKER_AUDIT_LAYER.PLUGIN });
    listWorkerAudits.mockResolvedValue([kept, stray]);

    await expect(listStudioPreviewConfirmations()).resolves.toEqual([kept]);
    expect(listWorkerAudits).toHaveBeenCalledWith(
      STUDIO_PREVIEW_CONFIRM_PLUGIN_ID,
      STUDIO_PREVIEW_CONFIRM_ROWS_KEPT,
    );
  });
});

describe("StudioPreviewConfirmRecords", () => {
  it("shows the empty state when nothing was confirmed", () => {
    render(<StudioPreviewConfirmRecords records={[]} />);
    expect(screen.getByText("pluginWorkers.previewConfirm.empty")).toBeTruthy();
  });

  it("shows worker, version and an idle pc-control note", () => {
    render(<StudioPreviewConfirmRecords records={[confirmRow()]} />);
    const row = JSON.stringify({ worker: "local-sync", version: "0.3.0" });
    expect(screen.getByText(`pluginWorkers.previewConfirm.row:${row}`)).toBeTruthy();
    const idle = screen.getByText(`pluginWorkers.previewConfirm.pcControlIdle:${pcWindow}`);
    expect(idle.className).toContain("text-fg-muted");
  });

  it("warns when pc control was called shortly before the confirm", () => {
    const record = confirmRow({ status: STUDIO_PREVIEW_CONFIRM_STATUS.ALLOWED_PC_CONTROL_ACTIVE });
    render(<StudioPreviewConfirmRecords records={[record]} />);
    const active = screen.getByText(`pluginWorkers.previewConfirm.pcControlActive:${pcWindow}`);
    expect(active.className).toContain("text-warning");
    expect(screen.queryByText(`pluginWorkers.previewConfirm.pcControlIdle:${pcWindow}`)).toBeNull();
  });

  it("falls back to a placeholder when the version is missing", () => {
    render(<StudioPreviewConfirmRecords records={[confirmRow({ plugin_version: null })]} />);
    const row = JSON.stringify({ worker: "local-sync", version: "—" });
    expect(screen.getByText(`pluginWorkers.previewConfirm.row:${row}`)).toBeTruthy();
  });
});
