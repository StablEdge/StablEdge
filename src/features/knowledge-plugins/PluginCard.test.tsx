/**
 * 回归：安装后的可选权限必须按 Workspace / Host 正确路由。
 *
 * `ui.open_external` / `agent.trigger` / `agent.capture` 是 Workspace 作用域；
 * 若误走 `PLUGIN_HOST_PERMISSION_SET`，宿主会拒绝且 UI 只剩无法定位的泛化错误。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import type { PluginCredentialStatus, PluginScheduleStatus } from "../../generated/commands";
import { CommandError } from "../../platform/invoke";
import { usePluginActivationStore } from "../plugin-workspace/pluginActivationStore";
import { PluginCard, PluginDetailModal } from "./PluginCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "zh-CN" },
  }),
}));

vi.mock("../../components/Skills/SkillCatalogCard", () => ({
  ACTION_BTN_CLASS: "",
  SkillCatalogCard: ({
    title,
    subtitle,
    leading,
    meta,
    footer,
    onClick,
  }: {
    title: string;
    subtitle?: string;
    leading?: ReactNode;
    meta?: ReactNode;
    footer?: ReactNode;
    onClick?: () => void;
  }) => (
    <div role={onClick ? "button" : undefined} onClick={onClick}>
      {leading}
      <h2>{title}</h2>
      {subtitle}
      <div>{meta}</div>
      <div>{footer}</div>
    </div>
  ),
}));

vi.mock("./PluginIcon", () => ({ PluginIcon: () => null }));

const setPluginResident = vi.hoisted(() =>
  vi.fn((pluginId: string, resident: boolean) => Promise.resolve(resident ? [pluginId] : [])),
);
vi.mock("../../platform/pluginWorkers", () => ({
  listWorkerPolicyGrants: () => Promise.resolve([]),
  grantWorkerPolicy: () => Promise.resolve(),
  listResidentPlugins: () => Promise.resolve([]),
  setPluginResident,
}));

const listPluginHostPermissions = vi.fn(() => Promise.resolve([]));
const listPluginWorkspacePermissions = vi.fn(() => Promise.resolve([]));
const setPluginHostPermission = vi.fn(() => Promise.resolve([]));
const setPluginWorkspacePermission = vi.fn(() => Promise.resolve([]));
const listPluginCredentials = vi.fn((): Promise<PluginCredentialStatus[]> => Promise.resolve([]));
const beginPluginOAuth = vi.fn(() => Promise.resolve());
const setPluginCredential = vi.fn(() => Promise.resolve());
const deletePluginCredential = vi.fn(() => Promise.resolve());
const setPluginOAuthClientSecret = vi.fn(() => Promise.resolve());
const deletePluginOAuthClientSecret = vi.fn(() => Promise.resolve());
const disconnectPluginOAuth = vi.fn(() => Promise.resolve());
const listPluginSchedules = vi.fn((): Promise<PluginScheduleStatus[]> => Promise.resolve([]));
const setPluginScheduleEnabled = vi.fn(() => Promise.resolve());
const setPluginSchedulePaused = vi.fn(() => Promise.resolve());
const retryPluginSchedule = vi.fn(() => Promise.resolve());
const loggerError = vi.fn();

vi.mock("./api", () => ({
  listPluginHostPermissions: (...args: unknown[]) => listPluginHostPermissions(...(args as [])),
  listPluginWorkspacePermissions: (...args: unknown[]) =>
    listPluginWorkspacePermissions(...(args as [])),
  setPluginHostPermission: (...args: unknown[]) => setPluginHostPermission(...(args as [])),
  setPluginWorkspacePermission: (...args: unknown[]) =>
    setPluginWorkspacePermission(...(args as [])),
  listPluginCredentials: (...args: unknown[]) => listPluginCredentials(...(args as [])),
  beginPluginOAuth: (...args: unknown[]) => beginPluginOAuth(...(args as [])),
  setPluginCredential: (...args: unknown[]) => setPluginCredential(...(args as [])),
  deletePluginCredential: (...args: unknown[]) => deletePluginCredential(...(args as [])),
  setPluginOAuthClientSecret: (...args: unknown[]) => setPluginOAuthClientSecret(...(args as [])),
  deletePluginOAuthClientSecret: (...args: unknown[]) =>
    deletePluginOAuthClientSecret(...(args as [])),
  disconnectPluginOAuth: (...args: unknown[]) => disconnectPluginOAuth(...(args as [])),
  listPluginSchedules: (...args: unknown[]) => listPluginSchedules(...(args as [])),
  setPluginScheduleEnabled: (...args: unknown[]) => setPluginScheduleEnabled(...(args as [])),
  setPluginSchedulePaused: (...args: unknown[]) => setPluginSchedulePaused(...(args as [])),
  retryPluginSchedule: (...args: unknown[]) => retryPluginSchedule(...(args as [])),
}));

vi.mock("../../platform/log", () => ({
  logger: { error: (...args: unknown[]) => loggerError(...args), warn: vi.fn(), info: vi.fn() },
}));

function plugin(overrides: Partial<KnowledgePlugin> = {}): KnowledgePlugin {
  return {
    pluginId: "com.example.demo",
    name: "Demo",
    pluginType: "workspace",
    hasIcon: false,
    languageLabels: [],
    version: "1.0.0",
    status: "enabled",
    source: "local",
    capabilities: [],
    grantedPermissions: [],
    optionalWorkspacePermissions: ["ui.open_external", "agent.trigger", "agent.capture"],
    optionalHostPermissions: ["net.fetch"],
    hostPermissions: [],
    hasBackgroundTasks: false,
    workspaceIds: ["main"],
    hasWorkspaces: true,
    hasKnowledgeProviders: false,
    hasSkills: false,
    workers: [],
    ...overrides,
  };
}

function renderCard(value: KnowledgePlugin = plugin(), onOpen = vi.fn()) {
  return {
    ...render(
      <PluginCard
        plugin={value}
        domainLabel="workspace"
        busy={null}
        onOpen={onOpen}
        onToggle={vi.fn()}
        onRemove={vi.fn()}
      />,
    ),
    onOpen,
  };
}

function renderDetail(value: KnowledgePlugin = plugin()) {
  return render(
    <PluginDetailModal
      plugin={value}
      busy={null}
      onClose={vi.fn()}
      onPermissionsChanged={vi.fn(async () => undefined)}
    />,
  );
}

describe("PluginCard permission routing", () => {
  beforeEach(() => {
    listPluginHostPermissions.mockReset().mockResolvedValue([]);
    listPluginWorkspacePermissions.mockReset().mockResolvedValue([]);
    setPluginHostPermission.mockReset().mockResolvedValue([]);
    setPluginWorkspacePermission.mockReset().mockResolvedValue([]);
    listPluginCredentials.mockReset().mockResolvedValue([]);
    beginPluginOAuth.mockReset().mockResolvedValue(undefined);
    listPluginSchedules.mockReset().mockResolvedValue([]);
    setPluginScheduleEnabled.mockReset().mockResolvedValue(undefined);
    setPluginSchedulePaused.mockReset().mockResolvedValue(undefined);
    retryPluginSchedule.mockReset().mockResolvedValue(undefined);
    loggerError.mockReset();
  });

  it("keeps the card concise and opens details when clicked", () => {
    const { onOpen } = renderCard(plugin({ description: "A concise plugin" }));

    expect(screen.getByText("A concise plugin")).toBeInTheDocument();
    expect(screen.queryByText("plugins.permissions.manageTitle")).not.toBeInTheDocument();
    expect(listPluginHostPermissions).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Demo/ }));
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("lets headless plugins switch between on-demand and resident", async () => {
    usePluginActivationStore.setState(usePluginActivationStore.getInitialState(), true);
    renderDetail(
      plugin({
        hasWorkspaces: false,
        workspaceIds: [],
        hasSkills: true,
        optionalWorkspacePermissions: [],
        optionalHostPermissions: [],
        workers: [{ id: "main", isolation: "sandboxed_plugin", executionPolicy: "sandbox" }],
      }),
    );

    const resident = screen.getByRole("radio", { name: "plugins.activation.resident" });
    expect(screen.getByRole("radio", { name: "plugins.activation.onDemand" })).toBeChecked();
    fireEvent.click(resident);
    await waitFor(() => expect(resident).toBeChecked());
    expect(setPluginResident).toHaveBeenCalledWith("com.example.demo", true);
    expect(usePluginActivationStore.getState().modes["com.example.demo"]).toBe("resident");
  });

  it("keeps the previous mode and says so when the host refuses to save", async () => {
    usePluginActivationStore.setState(usePluginActivationStore.getInitialState(), true);
    setPluginResident.mockRejectedValueOnce(new Error("PLUGIN_NOT_ACTIVATABLE"));
    renderDetail(
      plugin({
        hasWorkspaces: false,
        workspaceIds: [],
        hasSkills: true,
        optionalWorkspacePermissions: [],
        optionalHostPermissions: [],
        workers: [{ id: "main", isolation: "sandboxed_plugin", executionPolicy: "sandbox" }],
      }),
    );

    fireEvent.click(screen.getByRole("radio", { name: "plugins.activation.resident" }));
    expect(await screen.findByText("plugins.activation.saveFailed")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "plugins.activation.onDemand" })).toBeChecked();
  });

  it("does not offer an activation mode to plugins with a workspace", () => {
    renderDetail();
    expect(screen.queryByText("plugins.detail.section.usage")).not.toBeInTheDocument();
  });

  it("toggles recovered workspace permissions via PLUGIN_WORKSPACE_PERMISSION_SET", async () => {
    renderDetail();
    const checkbox = await screen.findByRole("switch", {
      name: "plugins.permission.ui_open_external",
    });
    fireEvent.click(checkbox);

    await waitFor(() =>
      expect(setPluginWorkspacePermission).toHaveBeenCalledWith(
        "com.example.demo",
        "main",
        "ui.open_external",
        true,
      ),
    );
    expect(setPluginHostPermission).not.toHaveBeenCalled();
  });

  it("logs structured diagnostics when permission load fails", async () => {
    const error = new CommandError({
      code: "UNAVAILABLE",
      message: "permission store unavailable",
      retryable: true,
    });
    listPluginWorkspacePermissions.mockRejectedValueOnce(error);
    renderDetail();

    await waitFor(() =>
      expect(loggerError).toHaveBeenCalledWith(
        "[knowledge-plugins] permission load failed",
        expect.objectContaining({
          pluginId: "com.example.demo",
          workspaceIds: ["main"],
          code: "UNAVAILABLE",
          message: "permission store unavailable",
        }),
      ),
    );
    expect(await screen.findByText("plugins.permissions.error")).toBeInTheDocument();
  });

  it("keeps true host permissions on PLUGIN_HOST_PERMISSION_SET", async () => {
    renderDetail();
    const checkbox = await screen.findByRole("switch", {
      name: "plugins.permission.net_fetch",
    });
    fireEvent.click(checkbox);

    await waitFor(() =>
      expect(setPluginHostPermission).toHaveBeenCalledWith("com.example.demo", "net.fetch", true),
    );
    expect(setPluginWorkspacePermission).not.toHaveBeenCalled();
  });

  it("shows Host-managed OAuth status and starts authorization", async () => {
    beginPluginOAuth.mockRejectedValueOnce(new Error("browser unavailable"));
    listPluginCredentials.mockResolvedValueOnce([
      {
        credential_id: "account",
        label: "Example account",
        kind: "oauth2",
        configured: false,
        oauth: {
          authorized: false,
          client_secret_configured: false,
          expires_at: null,
          needs_reauthorization: false,
          last_error_code: null,
          metadata: {},
        },
      },
    ]);
    renderDetail(
      plugin({
        credentials: [{ id: "account", label: "Example account", kind: "oauth2" }],
      }),
    );

    expect(await screen.findByText("plugins.credentials.unauthorized")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "plugins.credentials.authorize" }));
    await waitFor(() =>
      expect(beginPluginOAuth).toHaveBeenCalledWith("com.example.demo", "account"),
    );
  });

  it("logs structured diagnostics when a workspace permission update fails", async () => {
    const error = new CommandError({
      code: "PLUGIN_HOST_PERMISSION_INVALID",
      message: "workspace-scoped permission cannot be set as host",
      retryable: false,
    });
    setPluginWorkspacePermission.mockRejectedValueOnce(error);
    renderDetail();
    fireEvent.click(
      await screen.findByRole("switch", { name: "plugins.permission.agent_trigger" }),
    );

    await waitFor(() => expect(loggerError).toHaveBeenCalled());
    expect(loggerError).toHaveBeenCalledWith(
      "[knowledge-plugins] workspace permission update failed",
      expect.objectContaining({
        pluginId: "com.example.demo",
        workspaceId: "main",
        permission: "agent.trigger",
        granted: true,
        code: "PLUGIN_HOST_PERMISSION_INVALID",
        message: "workspace-scoped permission cannot be set as host",
      }),
    );
    expect(await screen.findByText("plugins.permissions.error")).toBeInTheDocument();
  });

  it("shows background task state and retries a failed task", async () => {
    listPluginSchedules.mockResolvedValue([
      {
        trigger_id: "sync-docs",
        worker_id: "sync",
        kind: "interval",
        operation: "docs.sync",
        interval_seconds: 900,
        catch_up: "once",
        enabled: true,
        paused: false,
        next_run_at: 2_000,
        last_run_at: 1_000,
        failure_count: 2,
        backoff_until: 2_100,
        last_error_code: "UPSTREAM_UNAVAILABLE",
      },
    ]);
    renderDetail(plugin({ hasBackgroundTasks: true }));

    expect(await screen.findByText("docs.sync")).toBeInTheDocument();
    expect(screen.getByText("UPSTREAM_UNAVAILABLE")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "plugins.tasks.retryNow" }));

    await waitFor(() =>
      expect(retryPluginSchedule).toHaveBeenCalledWith("com.example.demo", "sync-docs"),
    );
  });
});
