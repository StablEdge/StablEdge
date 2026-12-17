/**
 * 安装窗改版定稿的版式约定：身份区、权限分组、风险就近显示、确认项分级。只验结构与归属，
 * 勾选与提交逻辑由 `PluginInstallPreview.test.tsx` / `.windowDefaults.test.tsx` 覆盖。
 */
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PluginManifest } from "../../generated/commands";
import { PluginInstallPreview, type PluginInstallPreviewProps } from "./PluginInstallPreview";
import {
  baseManifest,
  FIXTURE_PLUGIN_ID,
  FIXTURE_WORKSPACE_ID,
  HOST_WORKER,
  permissionRequest,
  withWorkspace,
} from "./PluginInstallPreview.testFixtures";

const WORKER = "sync";
const SIGNATURE = "signed";

const GROUP = {
  REQUIRED: "plugins.install.permissions.required",
  WINDOW_APPEARANCE: "plugins.install.permissions.windowAppearance",
  OPTIONAL_WORKSPACE: "plugins.install.permissions.optionalWorkspace",
  WORKER_DEFERRED: "plugins.install.permissions.workerDeferred",
} as const;

const RISK = {
  ALWAYS_ON_TOP: "plugins.install.locations.risk.alwaysOnTop",
  TRANSPARENT: "plugins.install.locations.risk.transparent",
  AUTOSTART: "plugins.install.locations.risk.autostart",
  NET_LOCAL: "plugins.install.locations.risk.netLocal",
  FRAMELESS_TRANSPARENT: "plugins.install.locations.risk.framelessTransparent",
} as const;

const ACK = {
  UNSIGNED: /unsignedAcknowledgement/,
  REMOTE_IMAGES: /remoteImagesAcknowledgement/,
} as const;

const UNSIGNED_WARNING = "plugins.install.unsignedWarning";
const REMOTE_IMAGES_WARNING = "plugins.install.remoteImagesWarning";
const UNSIGNED_WARNING_PATTERN = /plugins\.install\.unsignedWarning/;
const REMOTE_IMAGES_WARNING_PATTERN = /plugins\.install\.remoteImagesWarning/;

function renderPreview(manifest: PluginManifest, props: Partial<PluginInstallPreviewProps> = {}) {
  render(
    <PluginInstallPreview
      manifest={manifest}
      confirming={false}
      onCancel={vi.fn()}
      onConfirm={vi.fn()}
      {...props}
    />,
  );
}

function signed(manifest: PluginManifest): PluginManifest {
  return { ...manifest, signature: SIGNATURE };
}

function withRequests(
  manifest: PluginManifest,
  requests: PluginManifest["requested_permissions"],
): PluginManifest {
  return { ...manifest, requested_permissions: requests };
}

function permissionBox(permission: string): HTMLElement {
  const escaped = permission.replace(/\./g, "\\.");
  return screen.getByRole("checkbox", { name: new RegExp(`\\(${escaped}\\)$`) });
}

/** 测试里没有文案资源，可读名回退成权限 id，一行里会出现两次同样的文字；取所在的那一行。 */
function permissionRow(container: HTMLElement, permission: string): HTMLElement | null {
  return within(container).getAllByText(permission)[0].closest("li");
}

/** 四组权限各一项：必需、窗口外观、其余可选、Worker（安装后授权）。 */
function groupedManifest(): PluginManifest {
  return withRequests(signed(withWorkspace(baseManifest())), [
    permissionRequest("storage.kv", HOST_WORKER, false),
    permissionRequest("ui.window.always_on_top", HOST_WORKER, true),
    permissionRequest("files.dialog", HOST_WORKER, true),
    permissionRequest("net.local", WORKER, true),
  ]);
}

describe("PluginInstallPreview layout · identity", () => {
  it("shows the signed status quietly and the plugin id, without the old heading", () => {
    renderPreview(signed(baseManifest()));
    expect(screen.getByText("plugins.install.signed")).toHaveClass("text-fg-subtle");
    expect(screen.queryByText("plugins.install.unsigned")).not.toBeInTheDocument();
    expect(screen.getByText(FIXTURE_PLUGIN_ID)).toBeInTheDocument();
    expect(screen.queryByText("plugins.manage.title")).not.toBeInTheDocument();
  });

  it("marks an unsigned package in the warning color", () => {
    renderPreview(baseManifest());
    expect(screen.getByText("plugins.install.unsigned")).toHaveClass("text-warning");
  });
});

describe("PluginInstallPreview layout · permission groups", () => {
  it("shows a single none line when nothing is requested", () => {
    renderPreview(baseManifest());
    for (const name of Object.values(GROUP)) {
      expect(screen.queryByRole("region", { name })).not.toBeInTheDocument();
    }
    expect(screen.getByText("plugins.install.locations.groupLabel")).toBeInTheDocument();
    expect(screen.getByText("pluginWorkers.none")).toBeInTheDocument();
  });

  it("hides the empty groups and drops the none line", () => {
    const requests = [permissionRequest("storage.kv", HOST_WORKER, false)];
    renderPreview(withRequests(baseManifest(), requests));
    expect(screen.getByRole("region", { name: GROUP.REQUIRED })).toBeVisible();
    const emptyGroups = [GROUP.WINDOW_APPEARANCE, GROUP.OPTIONAL_WORKSPACE, GROUP.WORKER_DEFERRED];
    for (const name of emptyGroups) {
      expect(screen.queryByRole("region", { name })).not.toBeInTheDocument();
    }
    expect(screen.queryByText("pluginWorkers.none")).not.toBeInTheDocument();
  });

  it("puts each permission into its own group", () => {
    renderPreview(groupedManifest());
    const required = screen.getByRole("region", { name: GROUP.REQUIRED });
    const appearance = screen.getByRole("region", { name: GROUP.WINDOW_APPEARANCE });
    const optional = screen.getByRole("region", { name: GROUP.OPTIONAL_WORKSPACE });
    const worker = screen.getByRole("region", { name: GROUP.WORKER_DEFERRED });
    expect(within(required).getByRole("checkbox", { name: /\(storage\.kv\)$/ })).toBeDisabled();
    expect(within(required).getByRole("checkbox", { name: /\(storage\.kv\)$/ })).toBeChecked();
    expect(
      within(appearance).getByRole("checkbox", { name: /\(ui\.window\.always_on_top\)$/ }),
    ).toBeChecked();
    expect(
      within(optional).getByRole("checkbox", { name: /\(files\.dialog\)$/ }),
    ).not.toBeChecked();
    expect(permissionRow(worker, "net.local")).not.toBeNull();
    expect(within(appearance).queryByText("files.dialog")).not.toBeInTheDocument();
  });

  it("lists worker permissions without a checkbox and with the deferred hint", () => {
    renderPreview(groupedManifest());
    const worker = screen.getByRole("region", { name: GROUP.WORKER_DEFERRED });
    expect(within(worker).queryByRole("checkbox")).not.toBeInTheDocument();
    expect(
      within(worker).getByText("plugins.install.permissions.workerDeferredHint"),
    ).toBeInTheDocument();
  });
});

describe("PluginInstallPreview layout · risks next to their permission", () => {
  it("describes a checkbox row with its risk and puts a worker risk in its row", () => {
    renderPreview(groupedManifest());
    expect(permissionBox("ui.window.always_on_top")).toHaveAccessibleDescription(
      RISK.ALWAYS_ON_TOP,
    );
    const worker = screen.getByRole("region", { name: GROUP.WORKER_DEFERRED });
    expect(permissionRow(worker, "net.local")).toHaveTextContent(RISK.NET_LOCAL);
  });

  it("shows a listed risk only once, under its permission", () => {
    renderPreview(
      withRequests(signed(withWorkspace(baseManifest())), [
        permissionRequest("ui.window.transparent", HOST_WORKER, true),
        permissionRequest("ui.window.always_on_top", HOST_WORKER, true),
      ]),
    );
    expect(screen.getAllByText(RISK.TRANSPARENT)).toHaveLength(1);
    expect(screen.getAllByText(RISK.ALWAYS_ON_TOP)).toHaveLength(1);
    const locations = screen.getByRole("region", { name: "plugins.install.locations.title" });
    expect(within(locations).queryByText(RISK.TRANSPARENT)).not.toBeInTheDocument();
    expect(permissionBox("ui.window.transparent")).toHaveAccessibleDescription(RISK.TRANSPARENT);
  });

  it("never shows the autostart risk while the other risks still show", () => {
    renderPreview(
      withRequests(signed(withWorkspace(baseManifest())), [
        permissionRequest("ui.window.autostart", HOST_WORKER, true),
        permissionRequest("ui.window.always_on_top", HOST_WORKER, true),
        permissionRequest("net.local", WORKER, true),
      ]),
    );
    expect(screen.queryByText(RISK.AUTOSTART)).not.toBeInTheDocument();
    expect(screen.getByText(RISK.ALWAYS_ON_TOP)).toBeInTheDocument();
    expect(screen.getByText(RISK.NET_LOCAL)).toBeInTheDocument();
  });

  it("puts the frameless transparent risk under the window location row", () => {
    const frameless = {
      id: "mini",
      title: "Mini",
      workspace: FIXTURE_WORKSPACE_ID,
      chrome: "none",
      transparent: true,
      launch: "panel",
    };
    renderPreview(signed(withWorkspace(baseManifest(), [frameless])));
    const row = screen.getByText(RISK.FRAMELESS_TRANSPARENT).closest("dd");
    expect(row?.previousElementSibling).toHaveTextContent("plugins.install.locations.window");
  });
});

describe("PluginInstallPreview layout · acknowledgements", () => {
  it("unsigned with a workspace: both warnings describe the single unsigned item", () => {
    renderPreview(withWorkspace(baseManifest()));
    const unsigned = screen.getByRole("checkbox", { name: ACK.UNSIGNED });
    expect(unsigned).toHaveAccessibleDescription(UNSIGNED_WARNING_PATTERN);
    expect(unsigned).toHaveAccessibleDescription(REMOTE_IMAGES_WARNING_PATTERN);
    expect(screen.getByText(UNSIGNED_WARNING)).toBeVisible();
    expect(screen.getByText(REMOTE_IMAGES_WARNING)).toBeVisible();
    expect(screen.queryByRole("checkbox", { name: ACK.REMOTE_IMAGES })).not.toBeInTheDocument();
    expect(unsigned.closest("label")).toHaveClass("bg-warning/10");
  });

  it("signed with a workspace: the remote images item is a plain notice", () => {
    renderPreview(signed(withWorkspace(baseManifest())));
    const remote = screen.getByRole("checkbox", { name: ACK.REMOTE_IMAGES });
    expect(remote).toHaveAccessibleDescription(REMOTE_IMAGES_WARNING);
    expect(remote.closest("label")).toHaveClass("border-line");
    expect(remote.closest("label")).not.toHaveClass("bg-warning/10");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the reinstall notice as a neutral status line", () => {
    renderPreview(signed(baseManifest()), { alreadyInstalled: true });
    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("plugins.install.reinstallNotice");
    expect(notice).toHaveClass("border-line");
    expect(notice.className).not.toMatch(/brand-500/);
  });
});
