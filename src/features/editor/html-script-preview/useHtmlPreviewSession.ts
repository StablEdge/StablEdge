/**
 * 内嵌脚本预览的会话：向宿主要一个 `http://127.0.0.1:<端口>/html-preview/<令牌>/<文件名>`，
 * 卸载、换档、重新运行时关掉旧会话。宿主侧安全模型见 `src-tauri/src/html_preview/mod.rs`。
 *
 * 联网档位（{@link resolveNetwork}）：本次运行里用户在预览条上改过的 > 工作区外一律「不联网」（Q3）
 * > 设置里的默认（Q4「仅加载资源」）。宿主开会话时才知道文件在不在工作区：第一次开出来发现在工作区外、
 * 而请求的档位又不是「不联网」时，这个会话**不交给 iframe**，直接关掉、按「不联网」重开，所以工作区外
 * 的页面一刻也不会按联网档位加载。
 *
 * 开不出来时（端口没绑好重试一次后仍失败、受保护目录、远程工作区）状态为 `failed`，调用方退回静态预览。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { HtmlPreviewNetwork } from "../../../generated/commands";
import { CMD } from "../../../platform/commands";
import { HTML_PREVIEW_ERROR } from "../../../platform/htmlPreviewErrorCodes";
import { CommandError, invokeCmd } from "../../../platform/invoke";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { diskPathKey } from "../disk-sync/diskPathKey";
import {
  DEFAULT_HTML_PREVIEW_NETWORK,
  HTML_PREVIEW_NETWORK,
  HTML_PREVIEW_NETWORK_ORDER,
  PREF_KEY_HTML_PREVIEW_NETWORK,
  SESSION_OPEN_RETRY_DELAY_MS,
} from "./constants";

export const HTML_PREVIEW_SESSION_STATUS = {
  OFF: "off",
  OPENING: "opening",
  READY: "ready",
  FAILED: "failed",
} as const;
export type HtmlPreviewSessionStatus =
  (typeof HTML_PREVIEW_SESSION_STATUS)[keyof typeof HTML_PREVIEW_SESSION_STATUS];

/** 本次运行里用户在预览条上给某个文件选的档位（按 diskPathKey）。 */
const networkOverrides = new Map<string, HtmlPreviewNetwork>();
/** 本次运行里宿主判定过在工作区外的文件。 */
const outsideWorkspace = new Set<string>();

export function isHtmlPreviewNetwork(value: unknown): value is HtmlPreviewNetwork {
  return (HTML_PREVIEW_NETWORK_ORDER as readonly unknown[]).includes(value);
}

/** 偏好原值 → 档位；没设过或被手改成未知值时按默认。 */
export function parseHtmlPreviewNetwork(raw: string | undefined): HtmlPreviewNetwork {
  return isHtmlPreviewNetwork(raw) ? raw : DEFAULT_HTML_PREVIEW_NETWORK;
}

export function resolveNetwork(input: {
  override: HtmlPreviewNetwork | undefined;
  outside: boolean;
  pref: string | undefined;
}): HtmlPreviewNetwork {
  if (input.override) return input.override;
  if (input.outside) return HTML_PREVIEW_NETWORK.OFFLINE;
  return parseHtmlPreviewNetwork(input.pref);
}

export interface HtmlPreviewSessionState {
  status: HtmlPreviewSessionStatus;
  /** iframe 的 src；重开期间保留上一个，免得画面闪白。 */
  url: string | null;
  /** 预览页的源：只收这个源的桥消息。 */
  origin: string | null;
  network: HtmlPreviewNetwork;
  /** 宿主判定的「在工作区内」；还没开出来过时为 null。 */
  inWorkspace: boolean | null;
  /** 失败时的错误码（`HTML_PREVIEW_*` / `SSH_LOCAL_ONLY_OPERATION` / `VALIDATION_FAILED` 等）。 */
  errorCode: string | null;
  /** 预览条上改档位：只对这个文件、本次运行有效。 */
  setNetwork: (network: HtmlPreviewNetwork) => void;
  /** 开一个新会话重新加载页面（重新运行、保存后刷新、失败后重试都走它）。 */
  reload: () => void;
}

interface SessionSnapshot {
  status: HtmlPreviewSessionStatus;
  url: string | null;
  origin: string | null;
  inWorkspace: boolean | null;
  errorCode: string | null;
}

const OFF_SNAPSHOT: SessionSnapshot = {
  status: HTML_PREVIEW_SESSION_STATUS.OFF,
  url: null,
  origin: null,
  inWorkspace: null,
  errorCode: null,
};

function closeQuietly(token: string): void {
  void invokeCmd(CMD.HTML_PREVIEW_SESSION_CLOSE, { token }).catch(() => undefined);
}

function errorCodeOf(error: unknown): string {
  return CommandError.is(error) ? error.code : "UNKNOWN";
}

/**
 * @param enabled 页面带脚本且用户开着「运行脚本」；为 false 时关掉会话、状态为 `off`。
 */
export function useHtmlPreviewSession(path: string, enabled: boolean): HtmlPreviewSessionState {
  const key = diskPathKey(path);
  const pref = useUiPreferences((s) => s.values[PREF_KEY_HTML_PREVIEW_NETWORK]);
  const [override, setOverride] = useState(() => networkOverrides.get(key));
  const [outside, setOutside] = useState(() => outsideWorkspace.has(key));
  const [attempt, setAttempt] = useState(0);
  const [snapshot, setSnapshot] = useState<SessionSnapshot>(OFF_SNAPSHOT);
  const overrideRef = useRef(override);
  overrideRef.current = override;

  // 换文件时重新读这个文件自己的记录。
  useEffect(() => {
    setOverride(networkOverrides.get(key));
    setOutside(outsideWorkspace.has(key));
  }, [key]);

  const network = resolveNetwork({ override, outside, pref });

  useEffect(() => {
    if (!enabled) {
      setSnapshot(OFF_SNAPSHOT);
      return;
    }
    let alive = true;
    let token: string | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    setSnapshot((prev) => ({ ...prev, status: HTML_PREVIEW_SESSION_STATUS.OPENING }));

    const open = async (retried: boolean): Promise<void> => {
      try {
        const info = await invokeCmd(CMD.HTML_PREVIEW_SESSION_OPEN, { path, network });
        if (!alive) {
          closeQuietly(info.token);
          return;
        }
        const mustGoOffline =
          !info.inWorkspace &&
          network !== HTML_PREVIEW_NETWORK.OFFLINE &&
          overrideRef.current === undefined;
        if (mustGoOffline) {
          closeQuietly(info.token);
          outsideWorkspace.add(key);
          setOutside(true); // network 变成 offline，effect 重跑
          return;
        }
        token = info.token;
        setSnapshot({
          status: HTML_PREVIEW_SESSION_STATUS.READY,
          url: info.url,
          origin: info.origin,
          inWorkspace: info.inWorkspace,
          errorCode: null,
        });
      } catch (error) {
        if (!alive) return;
        const code = errorCodeOf(error);
        if (!retried && code === HTML_PREVIEW_ERROR.HTML_PREVIEW_UNAVAILABLE) {
          retryTimer = setTimeout(() => void open(true), SESSION_OPEN_RETRY_DELAY_MS);
          return;
        }
        setSnapshot({
          ...OFF_SNAPSHOT,
          status: HTML_PREVIEW_SESSION_STATUS.FAILED,
          errorCode: code,
        });
      }
    };
    void open(false);

    return () => {
      alive = false;
      if (retryTimer !== null) clearTimeout(retryTimer);
      if (token !== null) closeQuietly(token);
    };
  }, [enabled, path, key, network, attempt]);

  const setNetwork = useCallback(
    (next: HtmlPreviewNetwork) => {
      networkOverrides.set(key, next);
      setOverride(next);
    },
    [key],
  );
  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  return { ...snapshot, network, setNetwork, reload };
}

/** 仅测试用：清空本次运行的档位记录。 */
export function resetHtmlPreviewSessionsForTest(): void {
  networkOverrides.clear();
  outsideWorkspace.clear();
}
