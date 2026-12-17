import { sidecarFetch } from "../../../../platform/sidecar";

/**
 * Sidecar 进程级 Agent 行为配置（`/api/v1/settings/general`）。
 *
 * 各字段都有真实消费端：`agent_safety_confirmation_enabled` 决定高风险工具
 * 执行前是否弹确认卡，`harness_enabled` 是 Complex 档的进程级 kill switch
 * （关闭后即使选 Complex 也强制回落 Lite），`lite_granular_todos_enabled`
 * 控制 Lite 是否追加细粒度 Todo 指南，`max_iterations` 是主循环的迭代熔断。
 *
 * 设置面板一律经本模块读写，不直连 `sidecarFetch`——否则每个 section 都要自己
 * 记住 endpoint 路径与 PUT 的部分更新语义。
 */
export interface AgentGeneralSettings {
  agent_safety_confirmation_enabled: boolean;
  approval_timeout_seconds: number;
  /** 不限时的确认 / 询问卡片类别，取值见 `entities/chat/cardTimeouts`。 */
  untimed_card_categories: string[];
  harness_enabled: boolean;
  lite_granular_todos_enabled: boolean;
  max_iterations: number;
  prompt_cache_ttl: "5m" | "1h";
  /** 同时在跑的子代理上限（含后台），范围见下方常量。 */
  subagent_max_concurrency: number;
  /** 非 git 项目影子仓库的补充排除规则（gitignore 语法，整表替换）。 */
  subagent_shadow_excludes: string[];
}

/** 子代理并发上限的取值范围（与 sidecar `delegate_limits.clamp_concurrency` 一致）。 */
export const SUBAGENT_CONCURRENCY_MIN = 1;
export const SUBAGENT_CONCURRENCY_MAX = 6;

/** 确认卡等待时长（秒），与 sidecar `AGENT_APPROVAL_TIMEOUT_SECONDS` 的夹取范围一致。 */
export const APPROVAL_TIMEOUT_SECONDS_MIN = 60;
export const APPROVAL_TIMEOUT_SECONDS_MAX = 360;

/** 单轮最大迭代次数的输入范围；0 表示不设上限。 */
export const MAX_ITERATIONS_MIN = 0;
export const MAX_ITERATIONS_MAX = 999;

export const AGENT_GENERAL_DEFAULTS: AgentGeneralSettings = {
  agent_safety_confirmation_enabled: true,
  approval_timeout_seconds: 120,
  untimed_card_categories: [],
  harness_enabled: true,
  lite_granular_todos_enabled: false,
  max_iterations: 0,
  prompt_cache_ttl: "1h",
  subagent_max_concurrency: SUBAGENT_CONCURRENCY_MAX,
  subagent_shadow_excludes: [],
};

const ENDPOINT = "/api/v1/settings/general";

export function fetchAgentGeneralSettings(): Promise<AgentGeneralSettings> {
  return sidecarFetch<AgentGeneralSettings>(ENDPOINT);
}

/** 全局默认安全档只能经宿主命令 `thread_safety_global_set` 写（手机安全档契约 §7.11）。 */
export const HOST_OWNED_FIELD = "agent_safety_confirmation_enabled";

/** PUT body：去掉宿主独占的字段，其余字段照旧部分更新。 */
export function sidecarPatchBody(patch: Partial<AgentGeneralSettings>): string {
  const { [HOST_OWNED_FIELD]: _hostOwned, ...rest } = patch;
  return JSON.stringify(rest);
}

/** 部分更新：宿主对未传字段不做改动，返回改后的完整快照。 */
export function patchAgentGeneralSettings(
  patch: Partial<Omit<AgentGeneralSettings, typeof HOST_OWNED_FIELD>>,
): Promise<AgentGeneralSettings> {
  return sidecarFetch<AgentGeneralSettings>(ENDPOINT, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: sidecarPatchBody(patch),
  });
}
