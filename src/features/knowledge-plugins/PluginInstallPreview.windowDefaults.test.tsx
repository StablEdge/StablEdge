import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PluginManifest } from "../../generated/commands";
import { PluginInstallPreview } from "./PluginInstallPreview";

const PLUGIN_ID = "com.example.float";
const WORKSPACE_ID = "float_ui";
const HOST = "host";
const LAUNCH_ROW = "plugins.install.launchMode.label";
const AUTOSTART_BOX = /\(ui\.window\.autostart\)$/;
const RESIDENT_HINT = "plugins.install.launchMode.residentHint";
const ON_DEMAND_HINT = "plugins.install.launchMode.onDemandHint";

const APPEARANCE = [
  "ui.window.transparent",
  "ui.window.always_on_top",
  "ui.window.hide_taskbar",
  "ui.window.position",
] as const;

interface RequestFixture {
  permission: string;
  worker: string;
  optional: boolean;
  scope: null;
}

function optional(permission: string): RequestFixture {
  return { permission, worker: HOST, optional: true, scope: null };
}

interface WindowFixture {
  id: string;
  workspace: string;
  launch?: string;
  open_on_startup?: boolean;
}

/** 已签名、带一个 workspace 的插件；`windows` 里没有主窗口时只有面板。 */
function windowManifest(
  windows: WindowFixture[],
  requested: RequestFixture[] = [],
  required: RequestFixture[] = [],
): PluginManifest {
  return {
    schema_version: 3,
    plugin_id: PLUGIN_ID,
    name: "Float",
    version: "1.0.0",
    signature: "signed",
    publisher: "Example",
    minimum_app_version: "0.4.5",
    capabilities: [],
    workspaces: [],
    workers: [],
    platforms: ["windows-x86_64"],
    contributions: {
      workspaces: [{ id: WORKSPACE_ID, title: "Float", entrypoint: "payload/ui/index.html" }],
      windows,
    },
    requested_permissions: [
      { permission: "ui.window", worker: HOST, optional: false, scope: null },
      ...required,
      ...requested,
    ],
  } as unknown as PluginManifest;
}

const MAIN_WINDOW: WindowFixture = { id: "clock", workspace: WORKSPACE_ID, launch: "window" };

type PreviewProps = Parameters<typeof PluginInstallPreview>[0];

function renderPreview(manifest: PluginManifest, props: Partial<PreviewProps> = {}) {
  const onConfirm = vi.fn();
  render(
    <PluginInstallPreview
      manifest={manifest}
      confirming={false}
      onCancel={vi.fn()}
      onConfirm={onConfirm}
      {...props}
    />,
  );
  // 带 workspace 的已签名包要先勾选远程图片确认，确认按钮才可用。
  fireEvent.click(screen.getByRole("checkbox", { name: /remoteImagesAcknowledgement/ }));
  return onConfirm;
}

function permissionBox(permission: string): HTMLElement {
  const escaped = permission.replace(/\./g, "\\.");
  return screen.getByRole("checkbox", { name: new RegExp(`\\(${escaped}\\)$`) });
}

function modeRadio(mode: "resident" | "onDemand"): HTMLElement {
  return screen.getByRole("radio", { name: `plugins.install.launchMode.${mode}` });
}

function clickInstall(): void {
  fireEvent.click(screen.getByRole("button", { name: "plugins.installBtn" }));
}

function clickInstallAndEnable(): void {
  fireEvent.click(screen.getByRole("button", { name: "plugins.installAndEnableBtn" }));
}

describe("PluginInstallPreview window permission defaults", () => {
  it("pre-checks the window appearance permissions but not the web window ones", () => {
    const requested = [
      ...APPEARANCE.map(optional),
      optional("ui.window.web"),
      optional("ui.window.web_any"),
    ];
    renderPreview(windowManifest([MAIN_WINDOW], requested));
    for (const permission of APPEARANCE) expect(permissionBox(permission)).toBeChecked();
    expect(permissionBox("ui.window.web")).not.toBeChecked();
    expect(permissionBox("ui.window.web_any")).not.toBeChecked();
  });

  it("submits the pre-checked appearance permissions as an explicit selection", () => {
    const manifest = windowManifest([MAIN_WINDOW], [optional("ui.window.position")]);
    const onConfirm = renderPreview(manifest);
    clickInstall();
    // ui.window.* 是 workspace 作用域权限，提交时不带 worker。
    const expected = [{ permission: "ui.window.position" }];
    expect(onConfirm).toHaveBeenLastCalledWith(expected, false, false, "on_demand");
  });

  it("lets the user uncheck a pre-checked appearance permission", () => {
    const manifest = windowManifest([MAIN_WINDOW], [optional("ui.window.transparent")]);
    const onConfirm = renderPreview(manifest);
    fireEvent.click(permissionBox("ui.window.transparent"));
    clickInstall();
    expect(onConfirm).toHaveBeenLastCalledWith([], false, false, "on_demand");
  });

  it("reinstall: unions granted permissions with the appearance defaults", () => {
    const requested = [
      optional("ui.window.position"),
      optional("ui.window.web"),
      optional("files.dialog"),
    ];
    renderPreview(windowManifest([MAIN_WINDOW], requested), {
      initialSelectedOptionalPermissions: [{ permission: "ui.window.web", worker: HOST }],
    });
    expect(permissionBox("ui.window.position")).toBeChecked();
    expect(permissionBox("ui.window.web")).toBeChecked();
    expect(permissionBox("files.dialog")).not.toBeChecked();
  });

  it("does not list an optional ui.window.autostart request", () => {
    renderPreview(windowManifest([MAIN_WINDOW], [optional("ui.window.autostart")]));
    expect(screen.queryByRole("checkbox", { name: AUTOSTART_BOX })).not.toBeInTheDocument();
  });

  it("does not list a required ui.window.autostart request either", () => {
    const required = [{ ...optional("ui.window.autostart"), optional: false }];
    renderPreview(windowManifest([MAIN_WINDOW], [], required));
    expect(screen.queryByRole("checkbox", { name: AUTOSTART_BOX })).not.toBeInTheDocument();
  });
});

describe("PluginInstallPreview declined permissions", () => {
  it("reinstall: does not pre-check declined appearance permissions, keeps the others", () => {
    const declined = ["ui.window.transparent", "ui.window.always_on_top"];
    renderPreview(windowManifest([MAIN_WINDOW], APPEARANCE.map(optional)), {
      declinedOptionalPermissions: declined,
    });
    expect(permissionBox("ui.window.transparent")).not.toBeChecked();
    expect(permissionBox("ui.window.always_on_top")).not.toBeChecked();
    expect(permissionBox("ui.window.hide_taskbar")).toBeChecked();
    expect(permissionBox("ui.window.position")).toBeChecked();
  });

  it("leaves a declined appearance permission out of the submitted selection", () => {
    const requested = [optional("ui.window.transparent"), optional("ui.window.position")];
    const onConfirm = renderPreview(windowManifest([MAIN_WINDOW], requested), {
      declinedOptionalPermissions: ["ui.window.transparent"],
    });
    clickInstall();
    const expected = [{ permission: "ui.window.position" }];
    expect(onConfirm).toHaveBeenLastCalledWith(expected, false, false, "on_demand");
  });

  it("still pre-checks granted permissions, including host ones named in the list", () => {
    const requested = [optional("ui.window.position"), optional("ui.window.web")];
    renderPreview(windowManifest([MAIN_WINDOW], [...requested, optional("net.fetch")]), {
      initialSelectedOptionalPermissions: [
        { permission: "ui.window.web", worker: HOST },
        { permission: "net.fetch", worker: HOST },
      ],
      // 被拒绝列表只针对 workspace 级勾选项，不影响 `worker: "host"` 的项。
      declinedOptionalPermissions: ["ui.window.position", "net.fetch"],
    });
    expect(permissionBox("ui.window.position")).not.toBeChecked();
    expect(permissionBox("ui.window.web")).toBeChecked();
    expect(permissionBox("net.fetch")).toBeChecked();
  });

  it("re-applies the defaults when the declined list changes", () => {
    const manifest = windowManifest([MAIN_WINDOW], [optional("ui.window.transparent")]);
    const view = render(
      <PluginInstallPreview
        manifest={manifest}
        confirming={false}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    expect(permissionBox("ui.window.transparent")).toBeChecked();
    view.rerender(
      <PluginInstallPreview
        manifest={manifest}
        confirming={false}
        declinedOptionalPermissions={["ui.window.transparent"]}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    expect(permissionBox("ui.window.transparent")).not.toBeChecked();
  });
});

describe("PluginInstallPreview launch mode", () => {
  it("hides the launch mode row and passes null when there is no main window", () => {
    const panelOnly = [{ id: "mini", workspace: WORKSPACE_ID, launch: "panel" }];
    const onConfirm = renderPreview(windowManifest(panelOnly));
    expect(screen.queryByRole("region", { name: LAUNCH_ROW })).not.toBeInTheDocument();
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
    clickInstallAndEnable();
    expect(onConfirm).toHaveBeenLastCalledWith([], true, false, null);
  });

  it("pre-selects manual for a main window without open_on_startup", () => {
    const onConfirm = renderPreview(windowManifest([MAIN_WINDOW]));
    expect(screen.getByRole("region", { name: LAUNCH_ROW })).toBeVisible();
    expect(modeRadio("onDemand")).toHaveAttribute("aria-checked", "true");
    expect(modeRadio("resident")).toHaveAttribute("aria-checked", "false");
    // 分段器旁只显示当前选项那一句说明。
    expect(screen.getByText(ON_DEMAND_HINT)).toBeInTheDocument();
    expect(screen.queryByText(RESIDENT_HINT)).not.toBeInTheDocument();
    clickInstallAndEnable();
    expect(onConfirm).toHaveBeenLastCalledWith([], true, false, "on_demand");
  });

  it("swaps the launch mode hint to the option the user switched to", () => {
    renderPreview(windowManifest([MAIN_WINDOW]));
    fireEvent.click(modeRadio("resident"));
    expect(screen.getByText(RESIDENT_HINT)).toBeInTheDocument();
    expect(screen.queryByText(ON_DEMAND_HINT)).not.toBeInTheDocument();
  });

  it("pre-selects resident when a main window declares open_on_startup", () => {
    const onConfirm = renderPreview(windowManifest([{ ...MAIN_WINDOW, open_on_startup: true }]));
    expect(modeRadio("resident")).toHaveAttribute("aria-checked", "true");
    clickInstallAndEnable();
    expect(onConfirm).toHaveBeenLastCalledWith([], true, false, "resident");
  });

  it("keeps the current launch mode on reinstall over the manifest default", () => {
    const manifest = windowManifest([{ ...MAIN_WINDOW, open_on_startup: true }]);
    const onConfirm = renderPreview(manifest, { currentLaunchMode: "on_demand" });
    expect(modeRadio("onDemand")).toHaveAttribute("aria-checked", "true");
    clickInstall();
    expect(onConfirm).toHaveBeenLastCalledWith([], false, false, "on_demand");
  });

  it("submits the launch mode the user switched to from both buttons", () => {
    const onConfirm = renderPreview(windowManifest([MAIN_WINDOW]));
    fireEvent.click(modeRadio("resident"));
    clickInstall();
    expect(onConfirm).toHaveBeenLastCalledWith([], false, false, "resident");
    clickInstallAndEnable();
    expect(onConfirm).toHaveBeenLastCalledWith([], true, false, "resident");
  });

  it("disables the launch mode choices while confirming", () => {
    render(
      <PluginInstallPreview
        manifest={windowManifest([MAIN_WINDOW])}
        confirming
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    for (const radio of screen.getAllByRole("radio")) expect(radio).toBeDisabled();
  });
});
