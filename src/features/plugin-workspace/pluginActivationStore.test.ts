import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginRecord } from "../../generated/commands";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import {
  DRAFT_ACTIVATION_KEY,
  activationMode,
  isWindowLaunchPlugin,
  mapActivatablePlugins,
  residentPlugins,
  showsActivationModeField,
  usePluginActivationStore,
} from "./pluginActivationStore";

const host = vi.hoisted(() => ({ resident: [] as string[], activatable: new Set<string>() }));

vi.mock("../../platform/pluginWorkers", () => ({
  listResidentPlugins: () => Promise.resolve([...host.resident]),
  setPluginResident: (pluginId: string, resident: boolean) => {
    if (resident && !host.activatable.has(pluginId)) {
      return Promise.reject(new Error("PLUGIN_NOT_ACTIVATABLE"));
    }
    host.resident = host.resident.filter((id) => id !== pluginId);
    if (resident) host.resident.push(pluginId);
    return Promise.resolve([...host.resident]);
  },
}));

function record(
  pluginId: string,
  manifest: Record<string, unknown>,
  status = "enabled",
): PluginRecord {
  return {
    plugin_id: pluginId,
    status,
    manifest: { name: pluginId, version: "1.0.0", ...manifest },
  } as unknown as PluginRecord;
}

const worker = { id: "main" };

describe("pluginActivationStore", () => {
  beforeEach(() => {
    usePluginActivationStore.setState(usePluginActivationStore.getInitialState(), true);
    host.resident = [];
    host.activatable = new Set(["always", "pc", "legacy"]);
  });

  it("only headless plugins with a worker and a skill are activatable", () => {
    const catalog = mapActivatablePlugins([
      record("pc", { workers: [worker], contributions: { skills: [{ id: "agent" }] } }),
      record("panel", {
        workers: [worker],
        contributions: { skills: [{ id: "agent" }], workspaces: [{ id: "main" }] },
      }),
      record("no-skill", { workers: [worker] }),
      record("off", { workers: [worker], contributions: { skills: [{}] } }, "disabled"),
    ]);
    expect(catalog.map((plugin) => plugin.pluginId)).toEqual(["pc"]);
  });

  it("sends only the plugins lit for this thread; the host adds resident ones", async () => {
    const store = usePluginActivationStore.getState();
    await store.setMode("always", "resident");
    store.toggleForThread("t1", "pc");
    store.toggleForThread("t2", "other");
    expect(usePluginActivationStore.getState().consumeForSend("t1")).toEqual(["pc"]);

    store.toggleForThread("t1", "pc");
    expect(usePluginActivationStore.getState().consumeForSend("t1")).toEqual([]);
  });

  it("mirrors the host's resident list", async () => {
    host.resident = ["pc"];
    await usePluginActivationStore.getState().loadResident();
    expect(usePluginActivationStore.getState().modes).toEqual({ pc: "resident" });

    await usePluginActivationStore.getState().setMode("pc", "on_demand");
    expect(host.resident).toEqual([]);
    expect(usePluginActivationStore.getState().modes).toEqual({});
  });

  it("moves resident settings saved by an older version to the host once", async () => {
    usePluginActivationStore.setState({ modes: { legacy: "resident", gone: "resident" } });
    await usePluginActivationStore.getState().loadResident();
    expect(host.resident).toEqual(["legacy"]);
    expect(usePluginActivationStore.getState().modes).toEqual({ legacy: "resident" });
  });

  it("does not persist the resident list locally", () => {
    const { partialize } = usePluginActivationStore.persist.getOptions();
    const persisted = partialize?.(usePluginActivationStore.getState()) as Record<string, unknown>;
    expect(persisted).not.toHaveProperty("modes");
  });

  it("moves draft activations and anchors only into the thread created from the draft", () => {
    const store = usePluginActivationStore.getState();
    store.toggleForThread(DRAFT_ACTIVATION_KEY, "pc");
    store.anchorSurface("plugin:canvas:main", DRAFT_ACTIVATION_KEY);
    store.anchorSurface("plugin:board:main", "t1");
    usePluginActivationStore.getState().adoptDraft("new");
    const { activatedByThread, surfaceAnchors } = usePluginActivationStore.getState();
    expect(activatedByThread[DRAFT_ACTIVATION_KEY]).toBeUndefined();
    expect(activatedByThread.new).toEqual(["pc"]);
    expect(surfaceAnchors).toEqual({ "plugin:canvas:main": "new", "plugin:board:main": "t1" });
    expect(usePluginActivationStore.getState().consumeForSend("new")).toEqual(["pc"]);
  });

  it("never merges draft activations into an existing thread on send", () => {
    usePluginActivationStore.getState().toggleForThread(DRAFT_ACTIVATION_KEY, "pc");
    expect(usePluginActivationStore.getState().consumeForSend("t1")).toEqual([]);
    expect(usePluginActivationStore.getState().activatedByThread[DRAFT_ACTIVATION_KEY]).toEqual([
      "pc",
    ]);
  });

  it("re-anchors a surface opened again elsewhere and releases it on close", () => {
    const store = usePluginActivationStore.getState();
    store.anchorSurface("plugin:canvas:main", "t1");
    store.anchorSurface("plugin:canvas:main", "t2");
    store.anchorSurface("plugin:board:main", "t1");
    expect(usePluginActivationStore.getState().surfaceAnchors["plugin:canvas:main"]).toBe("t2");
    usePluginActivationStore.getState().releaseSurfaces(["plugin:canvas:main"]);
    expect(usePluginActivationStore.getState().surfaceAnchors).toEqual({
      "plugin:board:main": "t1",
    });
    usePluginActivationStore.getState().releaseSurfaces();
    expect(usePluginActivationStore.getState().surfaceAnchors).toEqual({});
  });

  it("lists resident plugins from the current catalog only", () => {
    const store = usePluginActivationStore.getState();
    store.setCatalog(
      mapActivatablePlugins([
        record("pc", { workers: [worker], contributions: { skills: [{ id: "agent" }] } }),
      ]),
    );
    usePluginActivationStore.setState({ modes: { pc: "resident", uninstalled: "resident" } });
    expect(residentPlugins(usePluginActivationStore.getState()).map((p) => p.pluginId)).toEqual([
      "pc",
    ]);
  });

  it("activateForThread merges catalog plugins named in the composer, never removes", () => {
    const store = usePluginActivationStore.getState();
    store.setCatalog(
      mapActivatablePlugins([
        record("pc", { workers: [worker], contributions: { skills: [{ id: "agent" }] } }),
        record("doc", { workers: [worker], contributions: { skills: [{ id: "agent" }] } }),
      ]),
    );
    store.toggleForThread("t1", "doc");
    usePluginActivationStore.getState().activateForThread("t1", ["pc", "doc", "pc", "unknown"]);
    expect(usePluginActivationStore.getState().consumeForSend("t1")).toEqual(["doc", "pc"]);
    usePluginActivationStore.getState().activateForThread("t1", []);
    expect(usePluginActivationStore.getState().consumeForSend("t1")).toEqual(["doc", "pc"]);
    usePluginActivationStore.getState().activateForThread("t2", ["unknown"]);
    expect(usePluginActivationStore.getState().activatedByThread.t2).toBeUndefined();
  });

  it("window launch plugins share setMode but never join the agent catalog", async () => {
    host.activatable.add("float");
    const floatRecord = record("float", {
      workers: [worker],
      contributions: {
        skills: [{ id: "agent" }],
        workspaces: [{ id: "main" }],
        windows: [{ id: "float", workspace: "main" }],
      },
    });
    const store = usePluginActivationStore.getState();
    store.setCatalog(mapActivatablePlugins([floatRecord]));
    await store.setMode("float", "resident");

    const state = usePluginActivationStore.getState();
    expect(activationMode(state, "float")).toBe("resident");
    expect(state.catalog).toEqual([]);
    expect(residentPlugins(state)).toEqual([]);
    state.activateForThread("t1", ["float"]);
    expect(usePluginActivationStore.getState().consumeForSend("t1")).toEqual([]);

    await usePluginActivationStore.getState().setMode("float", "on_demand");
    expect(activationMode(usePluginActivationStore.getState(), "float")).toBe("on_demand");
  });

  it("shows the mode field for headless and window launch plugins only", () => {
    const base = {
      workers: [] as KnowledgePlugin["workers"],
      hasSkills: false,
      hasWorkspaces: true,
    };
    const windowPlugin = {
      ...base,
      launchWindowWorkspaceIds: ["main"],
    } as unknown as KnowledgePlugin;
    const panelPlugin = { ...base, launchWindowWorkspaceIds: [] } as unknown as KnowledgePlugin;
    const headless = {
      ...base,
      workers: [{ id: "main" }],
      hasSkills: true,
      hasWorkspaces: false,
    } as unknown as KnowledgePlugin;
    expect(isWindowLaunchPlugin(windowPlugin)).toBe(true);
    expect(isWindowLaunchPlugin({})).toBe(false);
    expect(showsActivationModeField(windowPlugin)).toBe(true);
    expect(showsActivationModeField(headless)).toBe(true);
    expect(showsActivationModeField(panelPlugin)).toBe(false);
  });
});
