import type { GlobalWorkerManifest } from "../../platform/pluginWorkers";

/** 全局 worker 服务的稳定标识：同一 service_id 的不同版本互不覆盖。 */
export function serviceKey(service: GlobalWorkerManifest) {
  return `${service.service_id}@${service.version}`;
}

/** 某插件某 Worker 的某项权限；三段都不含换行，用换行拼接不会撞键。 */
export function workerPermissionKey(pluginId: string, workerId: string, permission: string) {
  return `${pluginId}\n${workerId}\n${permission}`;
}
