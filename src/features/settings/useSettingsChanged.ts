import { useEffect, useRef } from "react";
import { EVENT } from "../../platform/events";
import type { SettingsChangedPayload } from "../../platform/settingsEvents";
import { listenHostEvent, type UnlistenFn } from "../../platform/listen";
import { logger } from "../../platform/log";

/**
 * `settings_changed`（`docs/events.md` §2.69）的共用订阅：宿主每组偏好写好后广播一条，
 * 载荷只有 section / 字段名 / 发起方，不带值，收到后各自重读。
 *
 * - 组件用 {@link useSettingsChanged}；
 * - store 不在 React 树里，用 {@link subscribeSettingsChanged}，自己保存返回的退订函数。
 */

/** section 取值，与宿主 `tui_bridge::protocol_settings_write::sections` 一致。 */
export const SETTINGS_SECTION = {
  MODELS: "models",
  SAFETY: "safety",
  WEB_RESEARCH: "web_research",
  RUNTIME: "runtime",
  SUBAGENT_WS: "subagent_ws",
  PROMPT_SUPPLEMENT: "prompt_supplement",
  STORAGE: "storage",
  DEFAULT_SHELL: "default_shell",
  AUTOSTART: "autostart",
  BROWSER: "browser",
} as const;

/** 拼 effect 依赖用的分隔符：section 名里不会出现。 */
const SECTION_KEY_SEPARATOR = "\u0000";

/**
 * 订阅 `settings_changed`：payload 的 section 命中 `sections` 任意一个就调 `onChange(payload)`。
 * 返回退订函数；`listen` 还没 resolve 时就退订也安全（resolve 后立刻注销）。监听失败只记 warn。
 */
export function subscribeSettingsChanged(
  sections: readonly string[],
  onChange: (payload: SettingsChangedPayload) => void,
): () => void {
  const wanted = new Set(sections);
  let disposed = false;
  let unlisten: UnlistenFn | null = null;
  // 包一层 Promise：监听入口同步抛错（如单测替身没给）也只落到下面的 catch，不打断调用方。
  void Promise.resolve()
    .then(() =>
      listenHostEvent(EVENT.HOST.SETTINGS_CHANGED, (event) => {
        if (disposed || !wanted.has(event.payload.section)) return;
        onChange(event.payload);
      }),
    )
    .then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    })
    .catch((error: unknown) => {
      logger.warn(`订阅 settings_changed 失败: ${String(error)}`);
    });
  return () => {
    disposed = true;
    unlisten?.();
    unlisten = null;
  };
}

/**
 * 组件里订阅 `settings_changed`：section 命中 `sections` 任意一个就调 `onChange`，卸载时退订。
 * `onChange` 每次渲染可以是新函数（内部存 ref，不会重订）；`sections` 按内容比较。
 */
export function useSettingsChanged(sections: readonly string[], onChange: () => void): void {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const sectionKey = sections.join(SECTION_KEY_SEPARATOR);
  useEffect(() => {
    const list = sectionKey === "" ? [] : sectionKey.split(SECTION_KEY_SEPARATOR);
    return subscribeSettingsChanged(list, () => onChangeRef.current());
  }, [sectionKey]);
}
