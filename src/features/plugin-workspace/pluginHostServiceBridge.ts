import { invokePluginHostService } from "../../platform/pluginHostServices";
import { requiredString } from "./bridgeMessaging";

export function invokePluginHostServiceFromBridge(
  pluginId: string,
  params: Record<string, unknown>,
  instanceId?: string,
): Promise<unknown> {
  return invokePluginHostService(
    pluginId,
    requiredString(params.service_id, "service_id"),
    requiredString(params.method, "method"),
    params.params,
    instanceId,
  );
}
