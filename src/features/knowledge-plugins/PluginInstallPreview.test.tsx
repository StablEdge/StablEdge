import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PluginManifest } from "../../generated/commands";
import { PluginInstallPreview } from "./PluginInstallPreview";

function manifest(): PluginManifest {
  return {
    schema_version: 3,
    plugin_id: "com.example.local",
    name: "Local Plugin",
    display_name: null,
    description: null,
    plugin_type: "utility",
    icon: null,
    i18n: null,
    version: "1.0.0",
    entrypoint: null,
    protocol_version: null,
    minimum_app_version: "0.3.8",
    capabilities: [],
    network_domains: [],
    resource_limits: null,
    workspaces: [],
    agent_integration: null,
    contributions: {
      knowledge_providers: [],
      workspaces: [],
      skills: [],
      resources: [],
      topbar_items: [],
      windows: [],
      pages: [],
      profile_items: [],
      editors: [],
      starter_cards: [],
      chat_chips: [],
    },
    workers: [],
    triggers: [],
    event_channels: [],
    credentials: [],
    requested_permissions: [],
    required_services: [],
    ai_runtime: null,
    platforms: ["windows-x86_64"],
    files: {},
    publisher: "Local user",
    publisher_key_id: null,
    signature: null,
  };
}

function trustedWorker(): PluginManifest["workers"][number] {
  return {
    id: "local",
    entrypoint: "payload/worker/main.mjs",
    protocol_version: "2.0",
    isolation: "sandboxed_plugin",
    activation: "on_demand",
    resource_limits: { memory_mb: 128, cpu_percent: 50, max_inflight: 4 },
    execution_policy: "trusted",
    host_only_methods: [],
  };
}

describe("PluginInstallPreview", () => {
  it("requires explicit acknowledgement for an unsigned package", () => {
    render(
      <PluginInstallPreview
        manifest={manifest()}
        confirming={false}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    // 未签名警告不再是单独的横幅，而是唯一那条确认项的说明。
    expect(screen.getByRole("checkbox")).toHaveAccessibleName(
      "plugins.install.unsignedAcknowledgement",
    );
    expect(screen.getByRole("checkbox")).toHaveAccessibleDescription(
      "plugins.install.unsignedWarning",
    );
    expect(screen.getByRole("button", { name: "plugins.installBtn" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "plugins.installAndEnableBtn" })).toBeDisabled();
  });

  it("shows declared network origins and trusted workers", () => {
    const value = manifest();
    value.requested_permissions = [
      {
        permission: "net.fetch",
        worker: "host",
        optional: false,
        scope: {
          domains: ["127.0.0.1:17641"],
          methods: ["GET"],
          paths: [],
        },
      },
    ];
    value.workers = [trustedWorker()];
    render(
      <PluginInstallPreview
        manifest={value}
        confirming={false}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    expect(screen.getByText("GET · 127.0.0.1:17641")).toBeInTheDocument();
    expect(screen.getByText("local")).toBeInTheDocument();
  });

  it("shows declared background triggers before installation", () => {
    const value = manifest();
    value.triggers = [
      {
        id: "sync-docs",
        kind: "interval",
        worker: "sync",
        operation: "docs.sync",
        minimum_interval_seconds: 900,
        default_enabled: true,
        catch_up: "once",
      },
    ];
    render(
      <PluginInstallPreview
        manifest={value}
        confirming={false}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    expect(screen.getByText(/sync-docs · interval · sync\/docs\.sync/)).toBeInTheDocument();
    expect(screen.getByText(/≥ 900s/)).toBeInTheDocument();
  });

  it("shows credential injection scope without any secret value", () => {
    const value = manifest();
    value.credentials = [
      {
        id: "access-token",
        label: "Access token",
        worker: "sync",
        allowed_origins: ["https://open.example.com"],
        injection: {
          location: "header",
          name: "authorization",
          prefix: "Bearer ",
        },
      },
    ];
    render(
      <PluginInstallPreview
        manifest={value}
        confirming={false}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    expect(
      screen.getByText(
        /Access token · static · sync · header:authorization · https:\/\/open\.example\.com/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("plugins.credentials.previewHint")).toBeInTheDocument();
  });

  it("requires approving trusted workers before installing", () => {
    const value = manifest();
    value.signature = "signed";
    value.workers = [trustedWorker()];
    const onConfirm = vi.fn();
    render(
      <PluginInstallPreview
        manifest={value}
        confirming={false}
        onCancel={vi.fn()}
        onConfirm={onConfirm}
      />,
    );

    const install = screen.getByRole("button", { name: "plugins.installBtn" });
    expect(install).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /trustedAcknowledgement/ }));
    expect(install).toBeEnabled();
    fireEvent.click(install);
    expect(onConfirm).toHaveBeenLastCalledWith([], false, true, null);
  });

  it("asks for each acknowledgement separately when unsigned and trusted", () => {
    const value = manifest();
    value.workers = [trustedWorker()];
    render(
      <PluginInstallPreview
        manifest={value}
        confirming={false}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    const install = screen.getByRole("button", { name: "plugins.installBtn" });
    fireEvent.click(screen.getByRole("checkbox", { name: /unsignedAcknowledgement/ }));
    expect(install).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /trustedAcknowledgement/ }));
    expect(install).toBeEnabled();
  });

  it("renders legacy manifests that omit newly added arrays", () => {
    const value = manifest();
    const legacy = value as unknown as Record<string, unknown>;
    delete legacy.requested_permissions;
    delete legacy.workers;
    delete legacy.platforms;
    legacy.contributions = {
      knowledge_providers: [],
      workspaces: [{ id: "legacy", title: "Legacy", entrypoint: "index.html" }],
      skills: [],
      resources: [],
      topbar_items: [],
    };

    expect(() =>
      render(
        <PluginInstallPreview
          manifest={legacy as unknown as PluginManifest}
          confirming={false}
          onCancel={vi.fn()}
          onConfirm={vi.fn()}
        />,
      ),
    ).not.toThrow();
  });
});
