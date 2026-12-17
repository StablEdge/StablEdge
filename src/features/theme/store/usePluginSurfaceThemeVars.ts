/**
 * 插件面板随 `host.theme_changed` 下发的 `--se-*` 变量。
 *
 * 从没用过主题时返回 undefined（载荷里不带 `vars`，和以前一样）；一旦发过非空变量，
 * 之后一直返回当前值（可能是空表），SDK 才知道要清掉上一套主题的变量。
 */
import { useEffect, useState } from "react";
import type { PluginThemeVars } from "../runtime/pluginThemeVars";
import { useUserThemeStore } from "./userThemeStore";

export function usePluginSurfaceThemeVars(): PluginThemeVars | undefined {
  const vars = useUserThemeStore((s) => s.runtime.pluginVars);
  const hasVars = Object.keys(vars).length > 0;
  const [sent, setSent] = useState(false);
  useEffect(() => {
    if (hasVars) setSent(true);
  }, [hasVars]);
  return hasVars || sent ? vars : undefined;
}
