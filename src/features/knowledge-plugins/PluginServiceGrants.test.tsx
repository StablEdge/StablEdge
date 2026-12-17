import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import { CommandError } from "../../platform/invoke";
import { PluginServiceGrants } from "./PluginServiceGrants";

const listGlobalWorkers = vi.hoisted(() => vi.fn());
const listWorkerServicePolicyGrants = vi.hoisted(() => vi.fn());
const grantWorkerServicePolicy = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("../../platform/pluginWorkers", () => ({
  listGlobalWorkers,
  listWorkerServicePolicyGrants,
  grantWorkerServicePolicy,
}));
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

const PLUGIN_ID = "com.example.caller";
const LOCAL_SERVICE = "com.example.local-svc";
const SANDBOX_SERVICE = "com.example.sandbox-svc";
const ACKNOWLEDGEMENT = /plugins\.servicePolicy\.confirmAcknowledgement/;
const CONFIRM = "plugins.servicePolicy.confirm";

function plugin(overrides: Partial<KnowledgePlugin> = {}): KnowledgePlugin {
  return {
    pluginId: PLUGIN_ID,
    name: "Caller",
    pluginType: "utility",
    hasIcon: false,
    languageLabels: [],
    version: "1.0.0",
    status: "enabled",
    source: "developer",
    capabilities: [],
    grantedPermissions: [],
    optionalWorkspacePermissions: [],
    optionalHostPermissions: [],
    hostPermissions: [],
    hasBackgroundTasks: false,
    workspaceIds: [],
    hasWorkspaces: false,
    hasKnowledgeProviders: false,
    hasSkills: false,
    workers: [{ id: "main", isolation: "sandboxed_plugin", executionPolicy: "sandbox" }],
    requiredServices: [
      { workerId: "main", serviceId: LOCAL_SERVICE },
      { workerId: "main", serviceId: SANDBOX_SERVICE },
    ],
    ...overrides,
  };
}

function service(serviceId: string, executionPolicy?: "sandbox" | "trusted" | "unrestricted") {
  return {
    status: "enabled",
    manifest: { service_id: serviceId, execution_policy: executionPolicy },
  };
}

function grant(overrides: Record<string, unknown> = {}) {
  return {
    plugin_id: PLUGIN_ID,
    worker_id: "main",
    service_id: LOCAL_SERVICE,
    granted_at: 1_700_000_000_000,
    in_effect: true,
    ...overrides,
  };
}

describe("PluginServiceGrants", () => {
  beforeEach(() => {
    listGlobalWorkers
      .mockReset()
      .mockResolvedValue([service(LOCAL_SERVICE, "unrestricted"), service(SANDBOX_SERVICE)]);
    listWorkerServicePolicyGrants.mockReset().mockResolvedValue([]);
    grantWorkerServicePolicy.mockReset().mockResolvedValue(undefined);
  });

  it("renders nothing and reads nothing when the plugin requires no service", () => {
    const { container } = render(
      <PluginServiceGrants plugin={plugin({ requiredServices: [] })} disabled={false} />,
    );
    expect(container).toBeEmptyDOMElement();
    expect(listGlobalWorkers).not.toHaveBeenCalled();
    expect(listWorkerServicePolicyGrants).not.toHaveBeenCalled();
  });

  it("only offers a grant for services that declare this-computer mode", async () => {
    render(<PluginServiceGrants plugin={plugin()} disabled={false} />);
    const rows = await screen.findAllByTestId("service-policy-row");
    expect(rows).toHaveLength(1);
    // 行里只显示服务名（没有名字时是 service id），Worker 只在 title 提示里。
    expect(rows[0]).toHaveTextContent(LOCAL_SERVICE);
    expect(rows[0]).not.toHaveTextContent("main");
    expect(rows[0]).toHaveAttribute("title", `main → ${LOCAL_SERVICE}`);
    expect(rows[0]).toHaveTextContent("plugins.servicePolicy.notGranted");
    expect(screen.queryByText(new RegExp(SANDBOX_SERVICE))).not.toBeInTheDocument();
    expect(listWorkerServicePolicyGrants).toHaveBeenCalledWith(PLUGIN_ID);
    expect(screen.queryByTestId("service-policy-grant")).not.toBeInTheDocument();
  });

  it("blocks confirm until the unchecked acknowledgement is ticked, then grants", async () => {
    render(<PluginServiceGrants plugin={plugin()} disabled={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "plugins.servicePolicy.grant" }));

    expect(screen.getByText("plugins.servicePolicy.confirmTitle")).toBeInTheDocument();
    expect(screen.getByText("plugins.servicePolicy.confirmDescription")).toBeInTheDocument();
    const checkbox = screen.getByRole("checkbox", { name: ACKNOWLEDGEMENT });
    const confirm = screen.getByRole("button", { name: CONFIRM });
    expect(checkbox).not.toBeChecked();
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(grantWorkerServicePolicy).not.toHaveBeenCalled();

    fireEvent.click(checkbox);
    expect(confirm).toBeEnabled();
    listWorkerServicePolicyGrants.mockResolvedValue([grant()]);
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(grantWorkerServicePolicy).toHaveBeenCalledWith(PLUGIN_ID, "main", LOCAL_SERVICE, true),
    );
    const row = screen.getByTestId("service-policy-row");
    await waitFor(() => expect(row).toHaveTextContent("plugins.servicePolicy.grantedAt"));
    expect(row).not.toHaveTextContent("plugins.servicePolicy.notGranted");
    expect(screen.queryByText("plugins.servicePolicy.confirmTitle")).not.toBeInTheDocument();
  });

  it("revokes a granted pair directly without a dialog", async () => {
    listWorkerServicePolicyGrants.mockResolvedValue([grant()]);
    render(<PluginServiceGrants plugin={plugin()} disabled={false} />);
    const row = await screen.findByTestId("service-policy-row");
    expect(row).toHaveTextContent("plugins.servicePolicy.granted");
    const [rowRevoke] = screen.getAllByRole("button", { name: "plugins.servicePolicy.revoke" });
    fireEvent.click(rowRevoke);
    await waitFor(() =>
      expect(grantWorkerServicePolicy).toHaveBeenCalledWith(
        PLUGIN_ID,
        "main",
        LOCAL_SERVICE,
        false,
      ),
    );
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("lists grants the plugin no longer needs, marks stale ones and revokes them", async () => {
    const stale = grant({ service_id: "com.example.gone", in_effect: false });
    listWorkerServicePolicyGrants.mockResolvedValue([grant(), stale]);
    render(<PluginServiceGrants plugin={plugin()} disabled={false} />);
    const row = await screen.findByTestId("service-policy-row");
    await waitFor(() => expect(row).toHaveTextContent("plugins.servicePolicy.grantedAt"));
    const items = screen.getAllByTestId("service-policy-grant");
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent("com.example.gone");
    expect(items[0]).toHaveAttribute("title", "main → com.example.gone");
    expect(items[0]).toHaveTextContent("plugins.servicePolicy.notInEffect");

    const revokes = screen.getAllByRole("button", { name: "plugins.servicePolicy.revoke" });
    fireEvent.click(revokes[revokes.length - 1]);
    await waitFor(() =>
      expect(grantWorkerServicePolicy).toHaveBeenCalledWith(
        PLUGIN_ID,
        "main",
        "com.example.gone",
        false,
      ),
    );
  });

  it("shows the load failure instead of an empty list", async () => {
    listWorkerServicePolicyGrants.mockRejectedValue(new Error("db"));
    render(<PluginServiceGrants plugin={plugin()} disabled={false} />);
    expect(await screen.findByText("plugins.servicePolicy.loadFailed")).toBeInTheDocument();
    expect(screen.queryByText("plugins.servicePolicy.grantedEmpty")).not.toBeInTheDocument();
  });

  it("explains a refused grant in plain language", async () => {
    grantWorkerServicePolicy.mockRejectedValue(
      new CommandError({
        code: "PLUGIN_WORKER_SERVICE_NOT_DECLARED",
        message: "PLUGIN_WORKER_SERVICE_NOT_DECLARED",
        retryable: false,
      }),
    );
    render(<PluginServiceGrants plugin={plugin()} disabled={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "plugins.servicePolicy.grant" }));
    fireEvent.click(screen.getByRole("checkbox", { name: ACKNOWLEDGEMENT }));
    fireEvent.click(screen.getByRole("button", { name: CONFIRM }));
    expect(
      await screen.findByText("plugins.servicePolicy.error.serviceNotDeclared"),
    ).toBeInTheDocument();
  });
});
