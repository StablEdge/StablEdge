/**
 * 插件包裹的展示事实（悬停卡、气泡共用）：按「最新声明 > 放入时记在引用里的值 > 插件快照」取。
 * 声明加载前、插件停用 / 卸载后拿不到声明时，「未验证」与插件名用引用里的值，不会一闪而过或丢失。
 */
import { useEffect, useState } from "react";
import type { PluginChipRef } from "../../../entities/chat";
import { logger } from "../../../platform/log";
import { openPluginSurface } from "../../plugin-pages/openPluginSurface";
import {
  PLUGIN_CHIP_LOG_TAG,
  PLUGIN_CHIP_OPEN_NONE,
  PLUGIN_CHIP_STATUS,
  type PluginChipStatus,
} from "./constants";
import type { PluginChatChipDecl, PluginChatChipOpenKind } from "./hostTypes";
import { findPluginChipDecl } from "./pluginChipDecls";
import { usePluginChipStatus } from "./pluginChipStatus";

/** 可打开的目标（排除 `none` 与缺 id）。 */
export interface PluginChipOpenTarget {
  kind: Exclude<PluginChatChipOpenKind, typeof PLUGIN_CHIP_OPEN_NONE>;
  id: string;
}

export interface PluginChipFacts {
  status: PluginChipStatus;
  decl: PluginChatChipDecl | null;
  verified: boolean;
  pluginName: string | null;
  publisher: string | null;
  /** 可用且声明了打开方式时才有。 */
  openTarget: PluginChipOpenTarget | null;
}

/** 声明（说明、插件名、是否签名、打开方式、发布者）；插件停用 / 卸载后列表里没有，为 null。 */
export function usePluginChipDecl(
  pluginId: string,
  chipId: string,
  status: PluginChipStatus,
): PluginChatChipDecl | null {
  const [decl, setDecl] = useState<PluginChatChipDecl | null>(null);
  useEffect(() => {
    let alive = true;
    void findPluginChipDecl(pluginId, chipId).then((found) => {
      if (alive) setDecl(found);
    });
    return () => {
      alive = false;
    };
  }, [pluginId, chipId, status]);
  return decl;
}

function openTargetOf(
  decl: PluginChatChipDecl | null,
  status: PluginChipStatus,
): PluginChipOpenTarget | null {
  const open = decl?.open;
  if (status !== PLUGIN_CHIP_STATUS.OK || !open?.id || open.kind === PLUGIN_CHIP_OPEN_NONE) {
    return null;
  }
  return { kind: open.kind, id: open.id };
}

/** 一个包裹当前的展示事实（订阅插件状态并读声明）。 */
export function usePluginChipFacts(reference: PluginChipRef): PluginChipFacts {
  const { status, pluginName: snapshotName } = usePluginChipStatus(reference.pluginId);
  const decl = usePluginChipDecl(reference.pluginId, reference.chipId, status);
  return {
    status,
    decl,
    verified: decl?.verified ?? reference.verified ?? true,
    pluginName: decl?.pluginName || reference.pluginName || snapshotName,
    publisher: decl?.publisher || null,
    openTarget: openTargetOf(decl, status),
  };
}

/** 按声明的打开方式打开（失败只记日志）。 */
export function openPluginChip(
  pluginId: string,
  target: PluginChipOpenTarget,
  threadId: string | null,
): void {
  void openPluginSurface(pluginId, target, threadId).catch((error: unknown) =>
    logger.warn(`${PLUGIN_CHIP_LOG_TAG} open failed`, { pluginId, error: String(error) }),
  );
}
