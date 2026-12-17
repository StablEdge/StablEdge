// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PluginWorkerDialogs, type PendingPermission } from "./PluginWorkerDialogs";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));

const AGENT_EVENTS_HINT = "pluginWorkers.permission.agentEventsHint";

function renderPermission(permission: string) {
  const pending: PendingPermission = { pluginId: "demo", workerId: "w1", permission, scope: {} };
  render(
    <PluginWorkerDialogs
      install={null}
      publisherKey=""
      developerMode={false}
      policy={null}
      permission={pending}
      busy={null}
      setInstall={vi.fn()}
      setPublisherKey={vi.fn()}
      setDeveloperMode={vi.fn()}
      setPolicy={vi.fn()}
      setPermission={vi.fn()}
      confirmInstall={vi.fn()}
      confirmPolicy={vi.fn()}
      confirmPermission={vi.fn()}
    />,
  );
}

describe("PluginWorkerDialogs · permission grant", () => {
  it("explains in plain words what agent.events lets the Worker see", () => {
    renderPermission("agent.events");
    expect(screen.getByText(AGENT_EVENTS_HINT)).toBeTruthy();
    expect(screen.getByText("(agent.events)")).toBeTruthy();
  });

  it("adds no extra line for other permissions", () => {
    renderPermission("storage.kv");
    expect(screen.queryByText(AGENT_EVENTS_HINT)).toBeNull();
  });
});
