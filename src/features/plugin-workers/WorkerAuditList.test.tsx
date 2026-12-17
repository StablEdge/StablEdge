// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { WorkerAuditRecord } from "../../platform/pluginWorkers";
import {
  STUDIO_PREVIEW_CONFIRM_METHOD,
  STUDIO_PREVIEW_CONFIRM_PLUGIN_ID,
  STUDIO_PREVIEW_PLUGIN_ID,
  WORKER_AUDIT_LAYER,
} from "../plugin-studio/studioPreviewConstants";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));

import { WorkerAuditList } from "./WorkerAuditList";

function audit(overrides: Partial<WorkerAuditRecord>): WorkerAuditRecord {
  return {
    audit_id: "a1",
    request_id: "r1",
    plugin_id: "demo",
    plugin_version: "1.0.0",
    worker_id: "w1",
    worker_instance_id: null,
    service_id: null,
    layer: WORKER_AUDIT_LAYER.PLUGIN,
    method: "sync.run",
    policy: "sandbox",
    status: "ok",
    error_code: null,
    duration_ms: 12,
    created_at: 1_700_000_000_000,
    ...overrides,
  };
}

describe("WorkerAuditList", () => {
  it("shows the empty state without rows", () => {
    render(<WorkerAuditList audits={[]} />);
    expect(screen.getByText("pluginWorkers.audit.empty")).toBeTruthy();
  });

  it("keeps ordinary plugin ids and layers as they are", () => {
    render(<WorkerAuditList audits={[audit({})]} />);
    expect(screen.getByText("demo · w1 · sync.run")).toBeTruthy();
    expect(screen.getByText("plugin · sandbox · 12 ms")).toBeTruthy();
  });

  it("shows a readable name instead of the studio preview reserved id", () => {
    render(<WorkerAuditList audits={[audit({ plugin_id: STUDIO_PREVIEW_PLUGIN_ID })]} />);
    const subject = "pluginWorkers.audit.studioPreviewPlugin · w1 · sync.run";
    expect(screen.getByText(subject)).toBeTruthy();
    expect(screen.queryByText(new RegExp(STUDIO_PREVIEW_PLUGIN_ID))).toBeNull();
  });

  it("labels confirm rows by reserved id and layer", () => {
    const row = audit({
      plugin_id: STUDIO_PREVIEW_CONFIRM_PLUGIN_ID,
      layer: WORKER_AUDIT_LAYER.STUDIO_PREVIEW_CONFIRM,
      method: STUDIO_PREVIEW_CONFIRM_METHOD,
      policy: "unrestricted",
      duration_ms: 0,
    });
    render(<WorkerAuditList audits={[row]} />);
    const label = "pluginWorkers.audit.studioPreviewConfirmPlugin";
    expect(screen.getByText(`${label} · w1 · ${STUDIO_PREVIEW_CONFIRM_METHOD}`)).toBeTruthy();
    expect(
      screen.getByText("pluginWorkers.audit.layerStudioPreviewConfirm · unrestricted · 0 ms"),
    ).toBeTruthy();
  });

  it("explains a service call refused for missing this-computer mode grant", () => {
    const row = audit({ status: "error", error_code: "PLUGIN_SERVICE_POLICY_NOT_GRANTED" });
    render(<WorkerAuditList audits={[row]} />);
    expect(screen.getByText("plugins.servicePolicy.error.notGranted")).toBeTruthy();
  });

  it("adds no hint for unrelated error codes", () => {
    render(<WorkerAuditList audits={[audit({ status: "error", error_code: "TIMEOUT" })]} />);
    expect(screen.queryByText(/plugins\.servicePolicy/)).toBeNull();
  });
});
