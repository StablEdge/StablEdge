/**
 * `workers[].host_only_methods` 打包校验：与 Rust `validate_v3_host_only.rs` 规则一致。
 *
 * - 每项 1～128 字符，只允许 [A-Za-z0-9._-]；不重复；最多 16 项；
 * - triggers / event_channels 的 operation 不得指向同一 Worker 的宿主专用方法
 *   （触发器、事件通道以 trigger / event 身份调用，必然被宿主拒绝，属死配置）。
 */

export const MAX_HOST_ONLY_METHODS = 16;
const HOST_ONLY_METHOD_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

/** 返回 Worker id → 宿主专用方法集合；格式错误时通过 fail 报告。 */
export function validateHostOnlyMethods(manifest, fail) {
  const byWorker = new Map();
  for (const worker of manifest.workers ?? []) {
    const methods = worker.host_only_methods;
    if (methods === undefined) continue;
    const path = `${worker.id ?? "workers"}.host_only_methods`;
    if (!Array.isArray(methods) || methods.length > MAX_HOST_ONLY_METHODS) {
      fail("PLUGIN_WORKER_INVALID", path, "host_only_methods must be an array of at most 16 items");
      continue;
    }
    const seen = new Set();
    for (const method of methods) {
      if (
        typeof method !== "string" ||
        !HOST_ONLY_METHOD_PATTERN.test(method) ||
        seen.has(method)
      ) {
        fail("PLUGIN_WORKER_INVALID", path, "Invalid or duplicated host-only method");
      }
      seen.add(method);
    }
    byWorker.set(worker.id, seen);
  }
  for (const [field, code] of [
    ["triggers", "PLUGIN_TRIGGER_INVALID"],
    ["event_channels", "PLUGIN_EVENT_CHANNEL_INVALID"],
  ]) {
    for (const item of manifest[field] ?? []) {
      if (byWorker.get(item.worker)?.has(item.operation)) {
        fail(code, item.id ?? field, "operation must not target a host-only method");
      }
    }
  }
  return byWorker;
}
