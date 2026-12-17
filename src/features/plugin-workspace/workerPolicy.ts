import type {
  PluginRecord,
  PluginWorkerExecutionPolicy,
  PluginWorkerIsolation,
} from "../../generated/commands";
import type { WorkerExecutionPolicy } from "../../platform/pluginWorkerTypes";

/**
 * Worker 执行策略的共用常量与两种推导，全仓只此一处定义。本模块不得 import
 * `plugin-topbar`（那边已依赖本目录，反向引用会成环）。
 *
 * - 缺省推导 `defaultBridgeWorkerPolicy`：插件界面 `worker.invoke` 没传 `policy` 时用。
 *   只看调用目标 Worker 在 manifest 里的 `isolation` 和是否带 `service_id`，只会给出
 *   unrestricted 或 sandbox；不读 `execution_policy`，也不读授权状态。
 * - 全量推导 `resolveWorkerPolicy`：顶栏条目（`plugin-topbar/pluginTopbarModel`）按
 *   `topbar_items[].worker` 预先算好请求策略时用。读 manifest `workers[]` 中该 Worker 的
 *   `isolation` 与 `execution_policy`，三档都可能给出；同样不读授权状态。
 *
 * 两者都只决定「请求哪一档」，授予与否始终由 broker 每次调用实时判定。
 */

/** manifest 中声明本电脑模式的 Worker 隔离档；与 Rust `PluginWorkerIsolation::DevUnrestricted` 一致。 */
export const WORKER_ISOLATION_DEV_UNRESTRICTED: PluginWorkerIsolation = "dev_unrestricted";
/** manifest 中申请受信任执行的声明值。 */
export const WORKER_DECLARED_TRUSTED: PluginWorkerExecutionPolicy = "trusted";

/** 发往 broker 的执行策略；授予与否只由 broker 判定。 */
export const WORKER_POLICY = {
  SANDBOX: "sandbox",
  TRUSTED: "trusted",
  UNRESTRICTED: "unrestricted",
} as const satisfies Record<string, WorkerExecutionPolicy>;

/**
 * 插件界面 `worker.invoke` 未传 `policy` 时的缺省档位。
 *
 * 声明 `dev_unrestricted` 的 Worker 不可能以 sandbox 档运行，缺省 sandbox 只会让 broker
 * 必然回 `PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH`，所以直接调这类 Worker 时缺省为
 * unrestricted。只按 manifest 声明推导、不读授权状态：授权仍由 broker 每次调用实时判定
 * （未授权回 `PLUGIN_WORKER_POLICY_DENIED`），不放宽任何权限。
 * 其余情况（含声明 trusted 的 Worker、带 service_id 的服务调用）保持 sandbox 不变。
 */
export function defaultBridgeWorkerPolicy(
  /** 生成类型与 `platform/pluginWorkerTypes` 的 manifest 都可传（后者 isolation 为 string）。 */
  worker: { isolation: string } | null | undefined,
  serviceId: string | null,
): WorkerExecutionPolicy {
  if (!serviceId && worker?.isolation === WORKER_ISOLATION_DEV_UNRESTRICTED) {
    return WORKER_POLICY.UNRESTRICTED;
  }
  return WORKER_POLICY.SANDBOX;
}

/**
 * 按 manifest 声明推导某个 Worker 的请求策略（全量推导，见模块头）。
 * 不读授权状态：broker 每次调用实时校验授权，前端既不会因此放宽权限，也没有授权缓存
 * 过期的问题；未授权时 broker 拒绝并回错误码。
 */
export function resolveWorkerPolicy(
  manifest: Pick<PluginRecord["manifest"], "workers">,
  workerId: string | null | undefined,
): WorkerExecutionPolicy {
  const worker = manifest.workers?.find((entry) => entry.id === workerId);
  if (worker?.isolation === WORKER_ISOLATION_DEV_UNRESTRICTED) return WORKER_POLICY.UNRESTRICTED;
  if (worker?.execution_policy === WORKER_DECLARED_TRUSTED) return WORKER_POLICY.TRUSTED;
  return WORKER_POLICY.SANDBOX;
}
