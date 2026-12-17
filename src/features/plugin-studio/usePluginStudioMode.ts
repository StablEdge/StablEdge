import { useCallback } from "react";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { useConfigStore } from "../../stores/configStore";

/**
 * 插件创作模式开关（设置页面板与输入框按钮共用）。
 *
 * 进入只改配置，由宿主在运行期授予项目目录与插件安装目录；建目录、写清单是 Agent 的活
 * （内置 plugin-creator skill + plugin_pack）。退出即收回全部授权：会话级 grant 撤销 +
 * 产品目录的运行期授予随配置回落。
 */
export function usePluginStudioMode() {
  const config = useConfigStore((s) => s.config);
  const saveConfig = useConfigStore((s) => s.saveConfig);
  const enabled = config?.pluginStudioEnabled ?? false;

  const enter = useCallback(async () => {
    if (!useConfigStore.getState().config) return;
    await saveConfig({ pluginStudioEnabled: true });
  }, [saveConfig]);

  const exit = useCallback(async () => {
    if (!useConfigStore.getState().config) return;
    await saveConfig({ pluginStudioEnabled: false });
    await invokeCmd(CMD.PLUGIN_STUDIO_GRANT_REVOKE, { scopeToken: requireAccountScopeToken() });
  }, [saveConfig]);

  return { ready: config !== null, enabled, enter, exit };
}
