/**
 * 全局工具显示名：聊天工具卡、团队角色、任务 agent 白名单共用同一张表。
 *
 * 工具在不同地方有三种写法——领域工具名（`terminal`）、旧的细粒度名（`shell_execute`）、
 * 团队档位 id（`terminal.execute`）——这里统一折算成一个显示名 id 再查翻译。
 * 查不到的（插件工具、手填的名字）返回空串，由调用方决定退回 id 还是通用标题。
 */
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { TOOL_LABEL_ALIASES, TOOL_LABEL_IDS, TOOL_LABEL_KEY_PREFIX } from "./constants";

type Translate = (key: string) => string;

/** 折算成显示名 id；带 action 时优先找「工具.action」，没有再退回工具本身。 */
export function toolLabelId(name: string, action = ""): string | null {
  const base = TOOL_LABEL_ALIASES[name] ?? name;
  if (action && !base.includes(".")) {
    const withAction = `${base}.${action}`;
    if (TOOL_LABEL_IDS.has(withAction)) return withAction;
  }
  return TOOL_LABEL_IDS.has(base) ? base : null;
}

/** `t` 须是 `common` namespace 的翻译函数。 */
export function toolLabel(t: Translate, name: string, action = ""): string {
  const id = toolLabelId(name, action);
  return id ? t(`${TOOL_LABEL_KEY_PREFIX}${id}`) : "";
}

/** 组件里用：返回 `(工具名, action?) => 显示名`，查不到为空串。 */
export function useToolLabel(): (name: string, action?: string) => string {
  const { t } = useTranslation("common");
  return useCallback((name: string, action = "") => toolLabel(t, name, action), [t]);
}
