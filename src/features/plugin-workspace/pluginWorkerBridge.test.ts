import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokePluginWorker } = vi.hoisted(() => ({ invokePluginWorker: vi.fn() }));

vi.mock("../../platform/pluginWorkers", () => ({
  invokePluginWorker,
  cancelPluginWorker: vi.fn(),
  getPluginWorkerStatus: vi.fn(),
}));
vi.mock("../../platform/pluginWorkspace", () => ({ invokePluginAiRuntime: vi.fn() }));

import type { PluginWorkerManifest } from "../../generated/commands";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import type { BridgeEnvelope } from "./bridgeValidation";
import { handleWorkerBridgeMethod, type WorkerBridgeSurface } from "./pluginWorkerBridge";
import type { AvailablePluginWorkspace } from "./pluginWorkspaceCatalog";
import {
  defaultBridgeWorkerPolicy,
  WORKER_DECLARED_TRUSTED,
  WORKER_ISOLATION_DEV_UNRESTRICTED,
  WORKER_POLICY,
} from "./workerPolicy";

const LOCAL_WORKER = "local";
const SANDBOX_WORKER = "boxed";
const TRUSTED_WORKER = "trusted";
const SERVICE_ID = "svc.local";

function worker(
  id: string,
  isolation: PluginWorkerManifest["isolation"],
  executionPolicy?: PluginWorkerManifest["execution_policy"],
): PluginWorkerManifest {
  return {
    id,
    isolation,
    ...(executionPolicy ? { execution_policy: executionPolicy } : {}),
  } as PluginWorkerManifest;
}

const definition = {
  pluginId: "com.example.worker",
  pluginVersion: "1.0.0",
  capabilities: [],
  agentIntegration: null,
  workers: [
    worker(LOCAL_WORKER, WORKER_ISOLATION_DEV_UNRESTRICTED),
    worker(SANDBOX_WORKER, "sandboxed_plugin"),
    worker(TRUSTED_WORKER, "sandboxed_plugin", WORKER_DECLARED_TRUSTED),
  ],
  requiredServices: [{ service_id: SERVICE_ID, worker: LOCAL_WORKER }],
} as unknown as AvailablePluginWorkspace;

function surface(): WorkerBridgeSurface {
  return {
    instanceId: "instance-1",
    workspaceId: "main",
    definition,
    pendingRequests: new Set(),
    snapshotVersion: () => null,
  };
}

function envelope(params: Record<string, unknown>): BridgeEnvelope {
  return {
    protocol_version: "1.0",
    instance_id: "instance-1",
    nonce: "nonce-1",
    request_id: "request-1",
    method: PLUGIN_WORKSPACE_METHOD.WORKER_INVOKE,
    params: { operation: "probe.echo", input: {}, ...params },
  };
}

async function invokedPolicy(params: Record<string, unknown>) {
  await handleWorkerBridgeMethod(envelope(params), surface());
  expect(invokePluginWorker).toHaveBeenCalledTimes(1);
  return (invokePluginWorker.mock.calls[0]?.[0] as { policy: string }).policy;
}

describe("worker.invoke policy", () => {
  beforeEach(() => {
    invokePluginWorker.mockReset();
    invokePluginWorker.mockResolvedValue({
      request_id: "r",
      result_json: "null",
      duration_ms: 1,
      service_id: null,
    });
  });

  it("defaults to unrestricted for a dev_unrestricted worker", async () => {
    expect(await invokedPolicy({ worker_id: LOCAL_WORKER })).toBe(WORKER_POLICY.UNRESTRICTED);
  });

  it("treats null like an omitted policy", async () => {
    expect(await invokedPolicy({ worker_id: LOCAL_WORKER, policy: null })).toBe(
      WORKER_POLICY.UNRESTRICTED,
    );
  });

  it("keeps sandbox for a sandboxed_plugin worker", async () => {
    expect(await invokedPolicy({ worker_id: SANDBOX_WORKER })).toBe(WORKER_POLICY.SANDBOX);
  });

  it("does not infer trusted from execution_policy", async () => {
    expect(await invokedPolicy({ worker_id: TRUSTED_WORKER })).toBe(WORKER_POLICY.SANDBOX);
  });

  it("passes an explicit sandbox through even for a dev_unrestricted worker", async () => {
    expect(await invokedPolicy({ worker_id: LOCAL_WORKER, policy: WORKER_POLICY.SANDBOX })).toBe(
      WORKER_POLICY.SANDBOX,
    );
  });

  it("passes an explicit unrestricted through", async () => {
    expect(
      await invokedPolicy({ worker_id: SANDBOX_WORKER, policy: WORKER_POLICY.UNRESTRICTED }),
    ).toBe(WORKER_POLICY.UNRESTRICTED);
  });

  it("keeps sandbox for service calls without a policy", async () => {
    expect(await invokedPolicy({ worker_id: LOCAL_WORKER, service_id: SERVICE_ID })).toBe(
      WORKER_POLICY.SANDBOX,
    );
  });

  it("rejects an invalid policy", async () => {
    await expect(
      handleWorkerBridgeMethod(envelope({ worker_id: LOCAL_WORKER, policy: "root" }), surface()),
    ).rejects.toMatchObject({ code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST });
    expect(invokePluginWorker).not.toHaveBeenCalled();
  });
});

describe("defaultBridgeWorkerPolicy", () => {
  it("derives only from the manifest isolation and the absence of a service", () => {
    const local = worker(LOCAL_WORKER, WORKER_ISOLATION_DEV_UNRESTRICTED);
    expect(defaultBridgeWorkerPolicy(local, null)).toBe(WORKER_POLICY.UNRESTRICTED);
    expect(defaultBridgeWorkerPolicy(local, SERVICE_ID)).toBe(WORKER_POLICY.SANDBOX);
    expect(defaultBridgeWorkerPolicy(undefined, null)).toBe(WORKER_POLICY.SANDBOX);
  });
});
