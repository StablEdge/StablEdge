import { useCallback, useEffect, useRef, useState } from "react";

import {
  getLidAwakeStatus,
  openLidAwakeLoginItems,
  setLidAwake,
  uninstallLidAwake,
  type LidAwakePatch,
  type LidAwakeStatus,
} from "../../platform/lidAwake";
import { EVENT } from "../../platform/events";
import { isTauriRuntime } from "../../platform/invoke";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { isMacOS } from "../../platform/os";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PREF_KEY_MAC_LID_PROMPT_SETTLED } from "./constants";

export interface LidAwakeController {
  /** null = 还在读。 */
  status: LidAwakeStatus | null;
  busy: boolean;
  error: string | null;
  update: (patch: LidAwakePatch) => Promise<void>;
  openLoginItems: () => Promise<void>;
  uninstall: () => Promise<void>;
}

/**
 * 合盖继续工作的状态与操作（保护清单 §47）。读宿主内存快照，并订阅
 * `lid_awake_status_changed`；改设置先乐观更新，失败回滚并给出 `error`。非 macOS 恒为 null。
 */
export function useLidAwake(): LidAwakeController {
  // 非 Tauri（单测 / 浏览器预览）不碰宿主，状态恒为 null。
  const macOS = isMacOS() && isTauriRuntime();
  const [status, setStatus] = useState<LidAwakeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef<LidAwakeStatus | null>(null);
  latest.current = status;

  useEffect(() => {
    if (!macOS) return;
    let alive = true;
    void getLidAwakeStatus().then((value) => alive && setStatus(value));
    const off = listenHostEvent(EVENT.HOST.LID_AWAKE_STATUS_CHANGED, (event) => {
      if (alive) setStatus(event.payload);
    });
    return () => {
      alive = false;
      void off.then((unlisten) => unlisten());
    };
  }, [macOS]);

  const run = useCallback(
    async (action: () => Promise<LidAwakeStatus | null>, optimistic?: LidAwakeStatus) => {
      const previous = latest.current;
      if (optimistic) setStatus(optimistic);
      setBusy(true);
      setError(null);
      try {
        const next = await action();
        if (next) setStatus(next);
      } catch (e) {
        logger.warn("lid awake action failed:", e);
        if (optimistic) setStatus(previous);
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const update = useCallback(
    (patch: LidAwakePatch) => {
      const current = latest.current;
      const optimistic = current
        ? {
            ...current,
            config: { ...current.config, ...patch },
            state:
              patch.enabled === undefined
                ? current.state
                : patch.enabled
                  ? ("starting" as const)
                  : ("off" as const),
          }
        : undefined;
      return run(() => setLidAwake(patch), optimistic);
    },
    [run],
  );

  const openLoginItems = useCallback(
    () => run(async () => (await openLidAwakeLoginItems(), null)),
    [run],
  );
  const uninstall = useCallback(
    () =>
      run(async () => {
        const next = await uninstallLidAwake();
        // 卸载后下次登录可以再弹一次合盖那一页（用户定方案 A）。
        useUiPreferences.getState().set(PREF_KEY_MAC_LID_PROMPT_SETTLED, "0");
        return next;
      }),
    [run],
  );

  return { status, busy, error, update, openLoginItems, uninstall };
}
