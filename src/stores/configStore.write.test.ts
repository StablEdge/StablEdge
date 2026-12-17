/**
 * 用户配置写入链路的回归（缺陷 0104：文件访问范围切到「全局」后弹回「受限」）。
 *
 * 宿主是整份覆盖写、没有写锁；旧实现让调用方传整份 config 快照，谁手里的快照旧，
 * 谁就把别人刚写的 access_scope 盖回去。这里用一份内存里的"宿主配置"模拟
 * `storage_user_config_get/save`，锁住：增量合并、串行、失败不改 store、旧读不覆盖新写。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SaveConfigRequest, UserConfigResponse } from "../generated/commands";

const { invokeCmd } = vi.hoisted(() => ({ invokeCmd: vi.fn() }));

vi.mock("../platform/invoke", () => ({ invokeCmd }));
vi.mock("../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope" }));

import { CMD } from "../platform/commands";
import { useConfigStore, type UserConfig } from "./configStore";
import { userConfigFromWire } from "./configWire";
import { resetConfigWriteQueueForTest } from "./configWriteQueue";

const INITIAL_HOST: UserConfigResponse = {
  knowledge_base_path: "D:/kb",
  knowledge_base_availability: "available",
  knowledge_base_external: false,
  legacy_shared_kb_path: "D:/home/StablEdge/KnowledgeBase",
  legacy_shared_kb_present: false,
  plugin_data_path: null,
  access_scope: "restricted",
  setup_completed: true,
  output_retention_days: 30,
  ai_runtime_budget_bytes: 1024,
  plugin_blob_item_limit_bytes: 64,
  plugin_blob_total_limit_bytes: 512,
  allow_unsigned_plugins: true,
  prompt_overrides: [],
  plugin_studio_enabled: false,
  agent_reads_user_terminal_logs: true,
  cli_unattended_profile: "read-only",
};

let host: UserConfigResponse;
let failNextSave: Error | null;
let getDelayMs: number;

function applySave(request: SaveConfigRequest): UserConfigResponse {
  host = {
    ...host,
    knowledge_base_path: request.knowledge_base_path,
    access_scope: request.access_scope,
    setup_completed: request.setup_completed,
    output_retention_days: request.output_retention_days ?? host.output_retention_days,
    ai_runtime_budget_bytes: request.ai_runtime_budget_bytes ?? host.ai_runtime_budget_bytes,
    allow_unsigned_plugins: request.allow_unsigned_plugins ?? host.allow_unsigned_plugins,
    plugin_studio_enabled: request.plugin_studio_enabled ?? host.plugin_studio_enabled,
    agent_reads_user_terminal_logs:
      request.agent_reads_user_terminal_logs ?? host.agent_reads_user_terminal_logs,
  };
  return { ...host };
}

/**
 * 模拟宿主：GET 在调用时刻读取、隔 `getDelayMs` 返回（模拟慢读），SAVE 整份覆盖写；
 * 都至少隔一个宏任务返回，便于制造交错。
 */
function installFakeHost() {
  invokeCmd.mockImplementation(async (cmd: string, args?: { request?: SaveConfigRequest }) => {
    if (cmd === CMD.STORAGE_USER_CONFIG_GET) {
      const snapshot = { ...host };
      await new Promise((r) => setTimeout(r, getDelayMs));
      return snapshot;
    }
    await new Promise((r) => setTimeout(r, 0));
    if (cmd === CMD.STORAGE_USER_CONFIG_SAVE) {
      if (failNextSave) {
        const error = failNextSave;
        failNextSave = null;
        throw error;
      }
      return applySave(args!.request!);
    }
    throw new Error(`unexpected command ${cmd}`);
  });
}

function savedRequests(): SaveConfigRequest[] {
  return invokeCmd.mock.calls
    .filter(([cmd]) => cmd === CMD.STORAGE_USER_CONFIG_SAVE)
    .map(([, args]) => (args as { request: SaveConfigRequest }).request);
}

describe("configStore 写入", () => {
  beforeEach(() => {
    resetConfigWriteQueueForTest();
    invokeCmd.mockReset();
    host = { ...INITIAL_HOST };
    failNextSave = null;
    getDelayMs = 0;
    installFakeHost();
    useConfigStore.setState({
      config: userConfigFromWire(INITIAL_HOST),
      saving: false,
      error: null,
    });
  });

  it("受限切到全局后，宿主与 store 都停在全局", async () => {
    await useConfigStore.getState().updateScope("full");

    expect(host.access_scope).toBe("full");
    expect(useConfigStore.getState().config?.accessScope).toBe("full");
    expect(useConfigStore.getState().saving).toBe(false);
  });

  it("持有旧快照的调用方保存别的字段，不会把已切到全局的范围盖回受限", async () => {
    // 另一窗口 / 另一 section 渲染时拿到的快照：范围还是 restricted。
    const staleSnapshot: UserConfig = userConfigFromWire(INITIAL_HOST);
    await useConfigStore.getState().updateScope("full");

    // 旧调用方式是 saveConfig({ ...staleSnapshot, outputRetentionDays: 7 })，会整份回写
    // access_scope=restricted。现在只提交改动字段，底稿由 store 在写入时向宿主现取。
    expect(staleSnapshot.accessScope).toBe("restricted");
    await useConfigStore.getState().saveConfig({ outputRetentionDays: 7 });

    expect(host.access_scope).toBe("full");
    expect(host.output_retention_days).toBe(7);
    expect(useConfigStore.getState().config).toMatchObject({
      accessScope: "full",
      outputRetentionDays: 7,
    });
  });

  it("另一窗口已写入全局时，本窗口 store 仍是旧值也不会覆盖宿主", async () => {
    host = { ...host, access_scope: "full" };
    expect(useConfigStore.getState().config?.accessScope).toBe("restricted");

    await useConfigStore.getState().saveConfig({ agentReadsUserTerminalLogs: false });

    expect(host.access_scope).toBe("full");
    expect(useConfigStore.getState().config?.accessScope).toBe("full");
    expect(savedRequests()[0].access_scope).toBe("full");
  });

  it("并发两次保存串行执行，后一次以前一次的结果为底", async () => {
    await Promise.all([
      useConfigStore.getState().updateScope("full"),
      useConfigStore.getState().saveConfig({ outputRetentionDays: 14 }),
    ]);

    const [first, second] = savedRequests();
    expect(first.access_scope).toBe("full");
    expect(second.access_scope).toBe("full");
    expect(second.output_retention_days).toBe(14);
    expect(host).toMatchObject({ access_scope: "full", output_retention_days: 14 });
    expect(useConfigStore.getState().saving).toBe(false);
  });

  it("函数式 patch 拿到的是写入时宿主的最新值", async () => {
    host = { ...host, plugin_blob_total_limit_bytes: 2048 };
    const seen: number[] = [];

    await useConfigStore.getState().saveConfig((latest) => {
      seen.push(latest.pluginBlobTotalLimitBytes);
      return { pluginBlobItemLimitBytes: 128 };
    });

    expect(seen).toEqual([2048]);
  });

  it("保存失败时 store 保持原值并记下错误，后续写入不受影响", async () => {
    failNextSave = new Error("SAVE_BOOM");

    await expect(useConfigStore.getState().updateScope("full")).rejects.toThrow("SAVE_BOOM");
    expect(useConfigStore.getState().config?.accessScope).toBe("restricted");
    expect(useConfigStore.getState().error).toContain("SAVE_BOOM");
    expect(useConfigStore.getState().saving).toBe(false);

    await useConfigStore.getState().updateScope("full");
    expect(useConfigStore.getState().config?.accessScope).toBe("full");
    expect(useConfigStore.getState().error).toBeNull();
  });

  it("写入前读宿主失败时放弃保存，不拿本地快照回写", async () => {
    invokeCmd.mockRejectedValueOnce(new Error("GET_BOOM"));

    await expect(useConfigStore.getState().updateScope("full")).rejects.toThrow("GET_BOOM");
    expect(savedRequests()).toHaveLength(0);
    expect(host.access_scope).toBe("restricted");
  });

  it("慢读的 loadConfig 不会用旧读结果盖掉随后保存成功的全局", async () => {
    // 启动重试 / 换号重读等场景：读先发出、返回得慢，用户在此期间切到全局。
    getDelayMs = 20;
    const load = useConfigStore.getState().loadConfig();
    const save = useConfigStore.getState().updateScope("full");
    await Promise.all([save, load]);

    expect(host.access_scope).toBe("full");

    expect(useConfigStore.getState().config?.accessScope).toBe("full");
  });

  it("宿主回包里的范围以宿主为准（未知值按宿主口径收窄为受限）", async () => {
    host = { ...host, access_scope: "unexpected" };
    await useConfigStore.getState().loadConfig();

    expect(useConfigStore.getState().config?.accessScope).toBe("restricted");
  });
});
