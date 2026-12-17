/**
 * 全局服务逐调用方授权（Q-60）的前端约定：错误码 → 白话文案（`kb` 命名空间）、哪些服务需要授权。
 *
 * 错误码与宿主对齐：`PLUGIN_SERVICE_POLICY_*` 见 `src-tauri/src/plugin_worker/codes.rs`；
 * 授予前校验的两个码见 `src-tauri/src/plugin_worker/broker/service_policy.rs`
 * `ensure_service_policy_grantable`。宿主报错形如 `CODE:detail`，经 Agent 工具或 Worker 内
 * `host.service.invoke` 转一手后还会被包进别的报错正文里，所以按子串认码。
 */
import { CommandError } from "../../platform/invoke";
import type { GlobalWorkerServiceRecord } from "../../platform/pluginWorkers";

export const SERVICE_POLICY_CODE = {
  /** 服务声明本电脑模式，而这个插件 Worker 没有授权。 */
  NOT_GRANTED: "PLUGIN_SERVICE_POLICY_NOT_GRANTED",
  /** 调用方要的档位高于服务自己声明的档位。 */
  EXCEEDS_DECLARED: "PLUGIN_SERVICE_POLICY_EXCEEDS_DECLARED",
  /** 宿主内部：复用的服务进程与本次判定的档位不一致。 */
  SPAWN_MISMATCH: "PLUGIN_SERVICE_POLICY_SPAWN_MISMATCH",
  /** 授予时：该 Worker 没在 `required_services[]` 里声明这个服务。 */
  SERVICE_NOT_DECLARED: "PLUGIN_WORKER_SERVICE_NOT_DECLARED",
  /** 授予时：服务没有声明本电脑模式，不需要也不接受授权。 */
  NOT_UNRESTRICTED: "PLUGIN_WORKER_POLICY_NOT_REQUESTED",
} as const;

/** 服务声明本电脑模式时 manifest `execution_policy` 的取值。 */
export const UNRESTRICTED_POLICY = "unrestricted";

/** 调用时会带出的码（Agent 工具输出、Worker 审计行、插件界面收到的报错）。 */
const RUNTIME_ERROR_KEYS: Readonly<Record<string, string>> = {
  [SERVICE_POLICY_CODE.NOT_GRANTED]: "plugins.servicePolicy.error.notGranted",
  [SERVICE_POLICY_CODE.EXCEEDS_DECLARED]: "plugins.servicePolicy.error.exceedsDeclared",
  [SERVICE_POLICY_CODE.SPAWN_MISMATCH]: "plugins.servicePolicy.error.spawnMismatch",
};

/** 只在授予命令上出现的码。 */
const GRANT_ERROR_KEYS: Readonly<Record<string, string>> = {
  [SERVICE_POLICY_CODE.SERVICE_NOT_DECLARED]: "plugins.servicePolicy.error.serviceNotDeclared",
  [SERVICE_POLICY_CODE.NOT_UNRESTRICTED]: "plugins.servicePolicy.error.notUnrestricted",
};

type Translate = (key: string) => string;

/** 文本里带了调用时的服务授权码就返回对应文案 key，否则 null。嵌套在别的报错里也认。 */
export function servicePolicyErrorKey(text: string | null | undefined): string | null {
  if (!text) return null;
  for (const [code, key] of Object.entries(RUNTIME_ERROR_KEYS)) {
    if (text.includes(code)) return key;
  }
  return null;
}

/** 授予 / 撤销 / 读列表失败的白话文案；不是服务授权相关的码返回 null，由调用方兜底。 */
export function servicePolicyErrorMessage(reason: unknown, t: Translate): string | null {
  if (!CommandError.is(reason)) return null;
  const key =
    GRANT_ERROR_KEYS[reason.code] ?? servicePolicyErrorKey(`${reason.code} ${reason.message}`);
  return key ? t(key) : null;
}

/** 已安装服务里声明了本电脑模式的 service_id（任一已安装版本声明即算，与宿主判定一致）。 */
export function unrestrictedServiceIds(services: GlobalWorkerServiceRecord[]): Set<string> {
  return new Set(
    services
      .filter((service) => service.manifest.execution_policy === UNRESTRICTED_POLICY)
      .map((service) => service.manifest.service_id),
  );
}
