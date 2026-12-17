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

describe("PluginInstallPreview optional permissions", () => {
  it("defaults optional Workspace and Host permissions off and submits explicit selections", () => {
    const value = manifest();
    value.signature = "signed";
    value.requested_permissions = [
      {
        permission: "storage.blob",
        worker: "host",
        optional: false,
        scope: null,
      },
      {
        permission: "files.dialog",
        worker: "host",
        optional: true,
        scope: null,
      },
      {
        permission: "net.fetch",
        worker: "host",
        optional: true,
        scope: null,
      },
      {
        permission: "service.invoke",
        worker: "network",
        optional: true,
        scope: null,
      },
    ];
    const onConfirm = vi.fn();
    render(
      <PluginInstallPreview
        manifest={value}
        confirming={false}
        onCancel={vi.fn()}
        onConfirm={onConfirm}
      />,
    );

    const required = screen.getByRole("checkbox", { name: /storage\.blob/ });
    const optional = screen.getByRole("checkbox", { name: /files\.dialog/ });
    const optionalHost = screen.getByRole("checkbox", { name: /net\.fetch/ });
    expect(required).toBeChecked();
    expect(required).toBeDisabled();
    expect(optional).not.toBeChecked();
    expect(optionalHost).not.toBeChecked();
    expect(screen.queryByRole("checkbox", { name: /service\.invoke/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "plugins.installBtn" }));
    expect(onConfirm).toHaveBeenLastCalledWith([], false, false, null);

    fireEvent.click(optional);
    fireEvent.click(optionalHost);
    fireEvent.click(screen.getByRole("button", { name: "plugins.installBtn" }));
    expect(onConfirm).toHaveBeenLastCalledWith(
      [{ permission: "files.dialog" }, { permission: "net.fetch", worker: "host" }],
      false,
      false,
      null,
    );

    fireEvent.click(screen.getByRole("button", { name: "plugins.installAndEnableBtn" }));
    expect(onConfirm).toHaveBeenLastCalledWith(
      [{ permission: "files.dialog" }, { permission: "net.fetch", worker: "host" }],
      true,
      false,
      null,
    );
  });

  it("preserves an existing optional grant on upgrade and allows revoking it", () => {
    const value = manifest();
    value.signature = "signed";
    value.requested_permissions = [
      {
        permission: "files.dialog",
        worker: "host",
        optional: true,
        scope: null,
      },
    ];
    const onConfirm = vi.fn();
    render(
      <PluginInstallPreview
        manifest={value}
        confirming={false}
        initialSelectedOptionalPermissions={[
          { permission: "files.dialog" },
          { permission: "removed.permission" },
        ]}
        onCancel={vi.fn()}
        onConfirm={onConfirm}
      />,
    );

    const optional = screen.getByRole("checkbox", { name: /files\.dialog/ });
    expect(optional).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "plugins.installBtn" }));
    expect(onConfirm).toHaveBeenLastCalledWith(
      [{ permission: "files.dialog" }],
      false,
      false,
      null,
    );

    fireEvent.click(optional);
    fireEvent.click(screen.getByRole("button", { name: "plugins.installBtn" }));
    expect(onConfirm).toHaveBeenLastCalledWith([], false, false, null);
  });
});
