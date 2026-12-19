import { useEffect, useState } from "react";
import { LINUX_CMD } from "../../platform/linuxCommands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import {
  visualUnavailableNote,
  type FocusCapabilities,
  type VisualUnavailableNote,
} from "./focusCapabilities";
import type { FocusPickerKind } from "./focusPickerKinds";

/** 问宿主的结果：`undefined` = 还没回来；`null` = 问不到（命令失败），按原样处理。 */
export type CapsState = FocusCapabilities | null | undefined;

/** `needed` 为真时问一次宿主能不能盯屏幕、窗口、怎么选；不需要时返回 `null`。 */
export function useFocusCapabilities(needed: boolean): CapsState {
  const [caps, setCaps] = useState<CapsState>(undefined);

  useEffect(() => {
    if (!needed || caps !== undefined) return;
    let live = true;
    void invokeCmd(LINUX_CMD.FOCUS_CAPABILITIES)
      .then((value) => value ?? null)
      .catch((e: unknown) => {
        logger.warn("focus capabilities failed:", e);
        return null;
      })
      .then((value) => {
        if (live) setCaps(value);
      });
    return () => {
      live = false;
    };
  }, [needed, caps]);

  return needed ? caps : null;
}

/**
 * 由问到的能力得出「用不了」的说明。`needed` 为假时（用不着说明）返回 `null`；
 * `"pending"` = 正在问；`null` = 不用说明（问不到、或有一类其实能用）。
 */
export function visualUnavailableState(
  needed: boolean,
  caps: CapsState,
  kinds: readonly FocusPickerKind[],
): VisualUnavailableNote | "pending" | null {
  if (!needed) return null;
  if (caps === undefined) return "pending";
  return caps ? visualUnavailableNote(kinds, caps) : null;
}

/**
 * `needed` 为真时（能选画面类、一个都没列出来）问一次宿主能不能盯屏幕、窗口。
 * 返回 `"pending"` = 正在问；`null` = 不用说明（用不着问、问不到、或有一类其实能用）。
 */
export function useVisualUnavailableNote(
  needed: boolean,
  kinds: readonly FocusPickerKind[],
): VisualUnavailableNote | "pending" | null {
  return visualUnavailableState(needed, useFocusCapabilities(needed), kinds);
}
