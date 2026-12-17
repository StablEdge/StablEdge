import { useEffect, useState } from "react";
import { logger } from "../../../../platform/log";
import { fetchAgentGeneralSettings } from "./generalSettings";
import { SETTINGS_SECTION, useSettingsChanged } from "../../useSettingsChanged";

/**
 * 「复杂任务编排」（`harness_enabled`）当前是否开着，给依赖它的设置项标「未生效」用（L11）。
 *
 * 开关本身在「模型与 Agent › 运行方式」，存在 sidecar；这里挂载时读一次。还没读到、读失败或
 * 返回值不像布尔时给 `null`，调用方按「开着」处理：宁可少标一次灰，也不把能用的设置说成没用。
 * 设置页每次切页都会重新挂载，在「运行方式」里改了开关再切过来就是新值；终端改了运行方式
 * （`settings_changed` 的 `runtime`）时就地重读。
 */
export function useHarnessEnabled(): boolean | null {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [revision, setRevision] = useState(0);
  useSettingsChanged([SETTINGS_SECTION.RUNTIME], () => setRevision((n) => n + 1));

  useEffect(() => {
    let cancelled = false;
    fetchAgentGeneralSettings()
      .then((settings) => {
        const value = settings?.harness_enabled;
        if (!cancelled) setEnabled(typeof value === "boolean" ? value : null);
      })
      .catch((error: unknown) => {
        logger.warn("[settings] 读取复杂任务编排开关失败", error);
      });
    return () => {
      cancelled = true;
    };
  }, [revision]);

  return enabled;
}
