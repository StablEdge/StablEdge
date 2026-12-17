/**
 * `starter_view.apply` 的执行（契约 §2「apply 的卡片绑定 / 执行」）：
 * 1. 只按 instanceId 找回开浮层时绑定的卡；页面发来的 card_id、action 等字段一律不看。
 *    每个浮层只认一次，第二次起拒绝。
 * 2. 复核全在前端（Rust 只按白名单放行，不再核），用当前示例卡列表（最新解析），不用开浮层时的快照：
 *    卡还在且 pluginId、cardId、source 都对得上、未过期，否则 CARD_NOT_FOUND；插件仍是 enabled，
 *    否则 PLUGIN_DISABLED；卡上还有 view，否则 NOT_DECLARED。几种情况都由调用方关浮层。
 * 3. 用列表里最新的这张卡走 {@link handlePluginCardClick}，和点卡片同一个入口，返回实际动作。
 */
import type { PluginStarterCard } from "../../../../generated/commands";
import { PLUGIN_WORKSPACE_ERROR } from "../../../../generated/pluginWorkspaceProtocol";
import { listPluginRecords } from "../../../../platform/pluginWorkspace";
import { PLUGIN_RECORD_STATUS_ENABLED } from "../../../plugin-pages/constants";
import { bridgeError } from "../../../plugin-workspace/bridgeMessaging";
import {
  clickActionOf,
  handlePluginCardClick,
  type PluginCardClickDeps,
} from "../pluginCardActions";
import type { StarterViewApplyResult } from "./starterViewBridgeHandler";
import { claimStarterViewApply, type StarterViewBinding } from "./starterViewStore";

export interface StarterViewApplyDeps {
  /** 当前示例卡列表里的插件卡（最新解析）。 */
  cards: () => readonly PluginStarterCard[];
  /** 和点卡片同一套依赖：填入、发送、对话 id。 */
  clickDeps: () => PluginCardClickDeps;
  isPluginEnabled?: (pluginId: string) => Promise<boolean>;
  now?: () => number;
}

/** 插件当前是否启用：按宿主插件列表现查，不用前端缓存。 */
export async function isPluginEnabledNow(pluginId: string): Promise<boolean> {
  const records = await listPluginRecords();
  return records.some(
    (record) => record.plugin_id === pluginId && record.status === PLUGIN_RECORD_STATUS_ENABLED,
  );
}

/** 绑定的那张卡在当前列表里的最新版本；已消失或已过期返回 null。 */
export function findBoundCard(
  binding: StarterViewBinding,
  cards: readonly PluginStarterCard[],
  now: number,
): PluginStarterCard | null {
  return (
    cards.find(
      (card) =>
        card.pluginId === binding.pluginId &&
        card.cardId === binding.cardId &&
        card.source === binding.source &&
        (card.expiresAt === null || card.expiresAt > now),
    ) ?? null
  );
}

export async function applyStarterView(
  instanceId: string,
  deps: StarterViewApplyDeps,
): Promise<StarterViewApplyResult> {
  const binding = claimStarterViewApply(instanceId);
  if (!binding) {
    throw bridgeError(
      PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_NOT_ACTIVE,
      "starter_view.apply can run only once per view",
    );
  }
  const card = findBoundCard(binding, deps.cards(), (deps.now ?? Date.now)());
  if (!card) {
    throw bridgeError(
      PLUGIN_WORKSPACE_ERROR.PLUGIN_STARTER_VIEW_CARD_NOT_FOUND,
      "the starter card is no longer available",
    );
  }
  const enabled = await (deps.isPluginEnabled ?? isPluginEnabledNow)(binding.pluginId);
  if (!enabled) {
    throw bridgeError(
      PLUGIN_WORKSPACE_ERROR.PLUGIN_STARTER_VIEW_PLUGIN_DISABLED,
      "the plugin has been turned off",
    );
  }
  if (!card.view) {
    throw bridgeError(
      PLUGIN_WORKSPACE_ERROR.PLUGIN_STARTER_VIEW_NOT_DECLARED,
      "the starter card no longer declares a view",
    );
  }
  const clickDeps = deps.clickDeps();
  handlePluginCardClick(card, clickDeps);
  return { action: clickActionOf(card, Boolean(clickDeps.onSend)) };
}
