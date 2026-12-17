/**
 * 总开关与「立即重试」：远端控制一级页（标题行的小开关 + 卡片上的重试）和设置 › 接入的状态条共用。
 *
 * 以前这段逻辑只在 `RemoteControlOverview` 里；一级页去掉顶部状态条以后两处都要用，收在这里，
 * 两边调用同一份，不各写一遍。
 */
import { useState } from "react";
import {
  getConnectorStatus,
  restartConnector,
  setChannelConfig,
  startConnector,
} from "../../api/channel";
import type {
  ChannelConfig,
  ConnectorLifecycleState,
  ConnectorStatus,
} from "../../generated/commands";
import { emitUiEvent } from "../../platform/emit";
import { EVENT } from "../../platform/events";
import { logger } from "../../platform/log";
import type { SettingsTab } from "../settings/navigation";
import { channelFailureOf, type ChannelFailure } from "./channelErrorHuman";
import { useConnectorStatus } from "./useConnectorStatus";

/** 设置 › 连接与账号 › 总览（原「远端控制」页只有一行摘要，0.4.6 删了）。 */
const ACCESS_SETTINGS_TAB: SettingsTab = "connect.overview";
/** 连接器已经在跑（或正在起 / 等重试）时，打开开关不再另起一次。 */
const RUNNING_STATES: ReadonlySet<ConnectorLifecycleState> = new Set([
  "starting",
  "healthy",
  "degraded",
  "backoff",
]);

/**
 * 开关从关变开、配置已保存后启动连接器：用户打开开关就是要开始收消息。
 *
 * 宿主的 start 对已在跑的进程只回当前状态（`channel/lifecycle.rs` 的 `start`），这里再先看一眼状态，
 * 不和开机自启、向导建号后的重启抢。启动失败不弹错：宿主已把每个账号没起来的原因记下，
 * 卡片上有提示条。
 */
async function startAfterEnable(): Promise<void> {
  const current = await getConnectorStatus();
  if (RUNNING_STATES.has(current.state)) return;
  await startConnector().catch((reason: unknown) =>
    logger.warn("[remote-control] connector start after enable failed", reason),
  );
}

/** 一级页标题行的「设置」：跳到设置 › 连接与账号 › 总览。 */
export function openAccessSettings(): void {
  emitUiEvent(EVENT.UI.OPEN_SETTINGS, { tab: ACCESS_SETTINGS_TAB }).catch((error: unknown) =>
    logger.warn("[remote-control] 打开设置失败:", error),
  );
}

export interface ConnectorControl {
  status: ConnectorStatus | null;
  busy: boolean;
  /** 开关 / 重试本身失败（如配置没写进去）；连接器起不来不算，那写在卡片上。 */
  failure: ChannelFailure | null;
  enabled: boolean;
  toggle: (next: boolean) => void;
  retry: () => void;
}

interface ConnectorControlOptions {
  /** 一级页配置还没读到时为 `null`：此时开关不动作（也不会被渲染）。 */
  config: ChannelConfig | null;
  onConfig: (config: ChannelConfig) => void;
  /** 启动过连接器后让调用方重新取按账号的问题码。 */
  onAccountsChanged?: () => void;
}

/** 连接器状态从哪里来：自己轮询（`useConnectorStatus`），或者读全局状态 store。 */
export interface ConnectorStatusSource {
  status: ConnectorStatus | null;
  setStatus: (status: ConnectorStatus | null) => void;
  refresh: () => void;
}

/** 设置页状态条用：自己轮询连接器状态。 */
export function useConnectorControl(options: ConnectorControlOptions): ConnectorControl {
  return useConnectorControlWith(useConnectorStatus(), options);
}

/** 一级页用：状态由调用方给（全局 store），这里不再另起一路轮询。 */
export function useConnectorControlWith(
  { status, setStatus, refresh }: ConnectorStatusSource,
  { config, onConfig, onAccountsChanged }: ConnectorControlOptions,
): ConnectorControl {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ChannelFailure | null>(null);
  const enabled = config?.enabled ?? false;

  const run = (action: () => Promise<void>) => {
    setBusy(true);
    setFailure(null);
    action()
      .catch((reason: unknown) => {
        logger.error("[remote-control] overview action failed", reason);
        setFailure(channelFailureOf(reason));
      })
      .finally(() => setBusy(false));
  };

  const toggle = (next: boolean) => {
    if (!config) return;
    run(async () => {
      onConfig(await setChannelConfig({ ...config, enabled: next }));
      if (next && !enabled) await startAfterEnable();
      refresh();
      onAccountsChanged?.();
    });
  };

  const retry = () =>
    run(async () => {
      try {
        setStatus(await restartConnector());
      } finally {
        onAccountsChanged?.();
      }
    });

  return { status, busy, failure, enabled, toggle, retry };
}
