import { CMD } from "./commands";
import { invokeCmd } from "./invoke";

/** sandbox surface 调用 Host Service 的唯一前端出口。业务 surface 不直接接触 IPC。 */
export function invokePluginHostService(
  pluginId: string,
  serviceId: string,
  method: string,
  params: unknown,
  instanceId?: string,
): Promise<unknown> {
  return invokeCmd(CMD.PLUGIN_HOST_SERVICE_INVOKE, {
    request: {
      plugin_id: pluginId,
      instance_id: instanceId ?? null,
      service_id: serviceId,
      method,
      params_json: JSON.stringify(params ?? {}),
    },
  }).then((resultJson) => JSON.parse(resultJson) as unknown);
}
