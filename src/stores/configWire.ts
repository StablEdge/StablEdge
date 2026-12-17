import {
  PROMPT_OVERRIDE_SCHEMA_VERSION,
  type PromptPipeline as PromptPipelineContract,
} from "../generated/promptProtocol";
import type {
  RemotePermission,
  SaveConfigRequest,
  UserConfigResponse,
} from "../generated/commands";

export type AccessScope = "restricted" | "full";
export type PromptPipeline = PromptPipelineContract;

const ACCESS_SCOPE_FULL: AccessScope = "full";
const ACCESS_SCOPE_RESTRICTED: AccessScope = "restricted";

export interface PromptOverride {
  schemaVersion: 1;
  pipeline: PromptPipeline;
  slot: "role";
  content: string;
  enabled: boolean;
  updatedAt: number;
}

export interface UserConfig {
  knowledgeBasePath: string;
  knowledgeBaseAvailability: string;
  knowledgeBaseExternal: boolean;
  /** 0.4.5 前的整机共享默认知识库路径（宿主给出）；不得再被选作知识库。 */
  legacySharedKbPath: string;
  /** 宿主判断：本账号用按账号默认知识库，且旧共享目录存在且非空。 */
  legacySharedKbPresent: boolean;
  /** null 表示使用当前账号容器内的默认 plugindata 目录。 */
  pluginDataPath: string | null;
  accessScope: AccessScope;
  setupCompleted: boolean;
  outputRetentionDays: number;
  aiRuntimeBudgetBytes: number;
  allowUnsignedPlugins: boolean;
  promptOverrides: PromptOverride[];
  /**
   * 插件创建模式。开启后授予项目目录与插件安装目录，关闭即收回。
   * 受保护目录只能这样放行，持久白名单 0.4.6 已删。
   */
  pluginStudioEnabled: boolean;
  /** 允许 Agent 读取用户手开终端的日志；关闭后只开放 Agent 自己命令的日志。缺省开启。 */
  agentReadsUserTerminalLogs: boolean;
  /**
   * 命令行（`stabledge exec`、IDE 经 ACP）无人值守轮最多到哪一档（Q-318 S1），宿主缺省只读。
   * 可选：缺省时保存请求不带这个字段，宿主保持原值。
   */
  cliUnattendedProfile?: RemotePermission;
  /** 单个插件 Blob 对象上限（字节）。缺省 64 MiB。 */
  pluginBlobItemLimitBytes: number;
  /** 每个插件 Blob 合计上限（字节）。缺省 512 MiB。 */
  pluginBlobTotalLimitBytes: number;
}

/** 调用方只描述要改的字段；函数形式在写入真正执行时拿到宿主最新值再算。 */
export type UserConfigPatch = Partial<UserConfig> | ((latest: UserConfig) => Partial<UserConfig>);

// 宿主 `AccessScope` 以 snake_case 序列化，只会是这两个值；收窄口径与宿主
// `storage_user_config_save` 一致（非 full 即 restricted），不在前端放宽。
function accessScopeFromWire(value: string): AccessScope {
  return value === ACCESS_SCOPE_FULL ? ACCESS_SCOPE_FULL : ACCESS_SCOPE_RESTRICTED;
}

/** 宿主回包 → 前端配置。所有字段以宿主为准，不保留任何本地副本字段。 */
export function userConfigFromWire(resp: UserConfigResponse): UserConfig {
  return {
    knowledgeBasePath: resp.knowledge_base_path,
    knowledgeBaseAvailability: resp.knowledge_base_availability,
    knowledgeBaseExternal: resp.knowledge_base_external,
    legacySharedKbPath: resp.legacy_shared_kb_path,
    legacySharedKbPresent: resp.legacy_shared_kb_present,
    pluginDataPath: resp.plugin_data_path,
    accessScope: accessScopeFromWire(resp.access_scope),
    setupCompleted: resp.setup_completed,
    outputRetentionDays: resp.output_retention_days,
    aiRuntimeBudgetBytes: resp.ai_runtime_budget_bytes,
    allowUnsignedPlugins: resp.allow_unsigned_plugins,
    promptOverrides: resp.prompt_overrides.map((item) => ({
      schemaVersion: PROMPT_OVERRIDE_SCHEMA_VERSION,
      pipeline: item.pipeline as PromptPipeline,
      slot: item.slot as "role",
      content: item.content,
      enabled: item.enabled,
      updatedAt: item.updated_at,
    })),
    pluginStudioEnabled: resp.plugin_studio_enabled,
    agentReadsUserTerminalLogs: resp.agent_reads_user_terminal_logs,
    cliUnattendedProfile: resp.cli_unattended_profile,
    pluginBlobItemLimitBytes: resp.plugin_blob_item_limit_bytes,
    pluginBlobTotalLimitBytes: resp.plugin_blob_total_limit_bytes,
  };
}

/** 前端配置 → 宿主保存请求（整份写；底稿必须是刚从宿主读到的最新值）。 */
export function saveRequestFromConfig(config: UserConfig): SaveConfigRequest {
  return {
    knowledge_base_path: config.knowledgeBasePath,
    access_scope: config.accessScope,
    setup_completed: config.setupCompleted,
    output_retention_days: config.outputRetentionDays,
    ai_runtime_budget_bytes: config.aiRuntimeBudgetBytes,
    allow_unsigned_plugins: config.allowUnsignedPlugins,
    prompt_overrides: config.promptOverrides.map((item) => ({
      schema_version: item.schemaVersion,
      pipeline: item.pipeline,
      slot: item.slot,
      content: item.content,
      enabled: item.enabled,
      updated_at: item.updatedAt,
    })),
    plugin_studio_enabled: config.pluginStudioEnabled,
    agent_reads_user_terminal_logs: config.agentReadsUserTerminalLogs,
    cli_unattended_profile: config.cliUnattendedProfile,
    plugin_blob_item_limit_bytes: config.pluginBlobItemLimitBytes,
    plugin_blob_total_limit_bytes: config.pluginBlobTotalLimitBytes,
  };
}

/** 把 patch 合到宿主最新值上；patch 不能改宿主派生的只读字段。 */
export function applyConfigPatch(latest: UserConfig, patch: UserConfigPatch): UserConfig {
  const fields = typeof patch === "function" ? patch(latest) : patch;
  return {
    ...latest,
    ...fields,
    knowledgeBaseAvailability: latest.knowledgeBaseAvailability,
    knowledgeBaseExternal: latest.knowledgeBaseExternal,
    legacySharedKbPath: latest.legacySharedKbPath,
    legacySharedKbPresent: latest.legacySharedKbPresent,
    pluginDataPath: latest.pluginDataPath,
  };
}
