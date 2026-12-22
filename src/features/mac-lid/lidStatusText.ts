/**
 * 合盖继续工作的状态文案（设置页开关下的状态行、托盘状态行、暂停 / 恢复通知）。
 * 纯函数：只决定用哪个词条键和插值，翻译由调用方的 `t` 完成（`settings` 命名空间）。
 */
import type { LidAwakeStatus } from "../../platform/lidAwake";

export interface LidText {
  key: string;
  values?: Record<string, string | number>;
}

/** 状态行的语气：正常 / 需要用户处理 / 暂停。 */
export type LidStatusTone = "active" | "muted" | "warning";

export interface LidStatusLine extends LidText {
  tone: LidStatusTone;
}

export function lidStatusLine(status: LidAwakeStatus): LidStatusLine {
  const percent = status.batteryPercent ?? 0;
  const threshold = status.config.batteryThreshold;
  const plain = (key: string, tone: LidStatusTone, values?: LidText["values"]): LidStatusLine => ({
    key,
    tone,
    values,
  });
  if (!status.supported) {
    return plain(
      status.unsupportedReason === "macos_version"
        ? "macLid.status.needsMacos13"
        : "macLid.status.unbundled",
      "muted",
    );
  }
  switch (status.state) {
    case "off":
    case "unsupported":
      return plain("macLid.status.off", "muted");
    case "starting":
      return plain("macLid.status.starting", "muted");
    case "needs_approval":
      return plain("macLid.status.needsApproval", "warning");
    case "helper_unreachable":
      return plain("macLid.status.unreachable", "warning");
    case "paused_battery":
      return plain("macLid.status.pausedBattery", "warning", { percent });
    case "paused_thermal":
      return plain("macLid.status.pausedThermal", "warning");
    case "active":
      if (!status.hasBattery) return plain("macLid.status.activeAc", "active");
      if (status.onAc) return plain("macLid.status.activeAcBattery", "active", { percent });
      if (threshold > 0) {
        return plain("macLid.status.activeBattery", "active", { percent, threshold });
      }
      return plain("macLid.status.activeBatteryNoLimit", "active", { percent });
  }
}

/** 菜单栏托盘勾选项下的状态行：比设置页更短。 */
export function lidTrayStatusLine(status: LidAwakeStatus): LidText | null {
  if (!status.supported) return null;
  switch (status.state) {
    case "off":
    case "unsupported":
      return { key: "macLid.tray.off" };
    case "needs_approval":
      return { key: "macLid.tray.needsApproval" };
    default:
      return lidStatusLine(status);
  }
}

/** 暂停 / 恢复时的系统通知；状态没有跨过「生效 ↔ 暂停」时返回 null。 */
export function lidTransitionNotice(
  previous: LidAwakeStatus | null,
  next: LidAwakeStatus,
): { title: LidText; body: LidText } | null {
  if (!previous || previous.state === next.state) return null;
  const percent = next.batteryPercent ?? 0;
  if (next.state === "paused_battery") {
    return {
      title: { key: "macLid.notify.pausedTitle" },
      body: { key: "macLid.notify.pausedBattery", values: { percent } },
    };
  }
  if (next.state === "paused_thermal") {
    return {
      title: { key: "macLid.notify.pausedTitle" },
      body: { key: "macLid.notify.pausedThermal" },
    };
  }
  if (
    next.state === "active" &&
    (previous.state === "paused_battery" || previous.state === "paused_thermal")
  ) {
    return {
      title: { key: "macLid.notify.resumedTitle" },
      body: {
        key:
          previous.state === "paused_battery"
            ? "macLid.notify.resumedBattery"
            : "macLid.notify.resumedThermal",
      },
    };
  }
  return null;
}

/** 预设阈值；其它值算「自定义」。 */
export const LID_THRESHOLD_PRESETS = [0, 10, 20, 30] as const;

export function isPresetThreshold(value: number): boolean {
  return (LID_THRESHOLD_PRESETS as readonly number[]).includes(value);
}
