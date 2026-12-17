import { grantWorkerPolicy, listWorkerPolicyGrants } from "../../platform/pluginWorkers";
import { listPlugins } from "./api";
import { hasWorkerGrant, localAccessWorkerIds } from "./useWorkerPolicyGrants";

/**
 * 给插件里声明了本电脑模式、还没授权的 Worker 一起授予 `unrestricted`（用户 12-02：普通用户不分 Worker）。
 * 只给接入卡的「允许并接入」用（能力位 PLUGIN_INLINE_GRANT）；插件不在已装列表里时抛错，不授任何权限。
 */
export async function grantLocalAccessForPlugin(pluginId: string): Promise<void> {
  const plugin = (await listPlugins()).find((item) => item.pluginId === pluginId);
  if (!plugin) throw new Error(`PLUGIN_NOT_FOUND: ${pluginId}`);
  const grants = await listWorkerPolicyGrants(pluginId);
  for (const workerId of localAccessWorkerIds(plugin)) {
    if (!hasWorkerGrant(grants, workerId, "unrestricted")) {
      await grantWorkerPolicy(pluginId, workerId, "unrestricted", true);
    }
  }
}
