/**
 * 点插件卡（方案 §4.2）。三种都调 `plugin_starter_card_invoke`，宿主据此记「最近使用」：
 * - fill：不等结果、忽略错误，和预置卡一样只填进输入框；
 * - invoke：宿主调插件的 `starter.*`，回执里给了要打开的位置就打开（工作区 / 整页 / 窗口）；
 * - send：宿主复核 agent.trigger 后交回 `sendPrompt`，当作用户消息发出；被拒就提示，
 *   不退成填入。
 * 另有 insert（「引入」，插件对话包裹）：不调 invoke，直接按卡上的 `chip` 放进输入框，见 pluginCardInsert.ts；
 * invoke 回执里带 `insert` 时也走那里。
 * 卡已失效或授权已收回时重拉列表，那张卡当场消失。
 */
import type {
  PluginStarterAction,
  PluginStarterCard,
  PluginStarterInvokeResult,
} from "../../../generated/commands";
import { getLocale, tChat } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { CommandError, invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { openPluginSurface } from "../../plugin-pages/openPluginSurface";
import { useSystemReminderStore } from "../../system-reminders/systemReminderStore";
import {
  PLUGIN_CARD_FAILED_BODY_KEY,
  PLUGIN_CARD_FAILED_TITLE_KEY,
  PLUGIN_CARD_GONE_BODY_KEY,
  PLUGIN_CARD_INSERT_FAILED_TITLE_KEY,
  PLUGIN_CARD_LOG_TAG,
  PLUGIN_CARD_NOT_GRANTED_BODY_KEY,
  PLUGIN_CARD_NOTICE_ID_PREFIX,
  PLUGIN_CARD_NOTICE_MS,
  PLUGIN_CARD_SEND_FAILED_TITLE_KEY,
  PLUGIN_STARTER_ERROR,
  PLUGIN_STARTER_INSERT_ACTION,
} from "./pluginCardConstants";
import {
  isInsertStarterCard,
  starterCardChipOf,
  starterInsertOf,
  type PluginCardClickAction,
} from "./pluginCardChip";
import { insertStarterChip } from "./pluginCardInsert";
import { refreshPluginStarterCards } from "./usePluginStarterCards";

/** 实际按哪种处理：宿主只会给有授权的 send 卡；调用方没接发送时再兜一层按 fill。 */
export function clickActionOf(
  card: PluginStarterCard,
  canSendHere: boolean,
): PluginCardClickAction {
  if (isInsertStarterCard(card)) return PLUGIN_STARTER_INSERT_ACTION;
  // 宿主校验过 insert 卡必带 chip；万一没带，按 fill 填入正文，不报错。
  if (card.action === PLUGIN_STARTER_INSERT_ACTION) return "fill";
  if (card.action === "send" && !(canSendHere && card.canSend)) return "fill";
  return card.action;
}

/** 失败提示：同一插件再失败时覆盖上一条。 */
export function notifyPluginCardFailed(
  card: PluginStarterCard,
  titleKey: string = PLUGIN_CARD_FAILED_TITLE_KEY,
  bodyKey: string = PLUGIN_CARD_FAILED_BODY_KEY,
): void {
  useSystemReminderStore.getState().upsert({
    id: `${PLUGIN_CARD_NOTICE_ID_PREFIX}${card.pluginId}`,
    tone: "warning",
    title: tChat(titleKey, { plugin: card.pluginName }),
    message: tChat(bodyKey),
    autoDismissMs: PLUGIN_CARD_NOTICE_MS,
  });
}

function errorCodeOf(error: unknown): string | null {
  return CommandError.is(error) ? error.code : null;
}

/** 引入失败的提示：标题固定，正文按错误码。 */
function onInsertFailed(card: PluginStarterCard): (bodyKey: string) => void {
  return (bodyKey) => notifyPluginCardFailed(card, PLUGIN_CARD_INSERT_FAILED_TITLE_KEY, bodyKey);
}

function logFailure(card: PluginStarterCard, action: PluginStarterAction, error: unknown): void {
  logger.warn(`${PLUGIN_CARD_LOG_TAG} starter ${action} failed`, {
    pluginId: card.pluginId,
    cardId: card.cardId,
    error: String(error),
  });
}

function invokeCard(card: PluginStarterCard): Promise<PluginStarterInvokeResult> {
  return invokeCmd(CMD.PLUGIN_STARTER_CARD_INVOKE, {
    pluginId: card.pluginId,
    cardId: card.cardId,
    locale: getLocale(),
  });
}

/** 卡已失效时重拉列表并返回对应的提示正文；其余错误返回通用正文。 */
function failureBodyOf(error: unknown): string {
  const code = errorCodeOf(error);
  if (code === PLUGIN_STARTER_ERROR.SEND_NOT_GRANTED) {
    refreshPluginStarterCards();
    return PLUGIN_CARD_NOT_GRANTED_BODY_KEY;
  }
  if (code === PLUGIN_STARTER_ERROR.CARD_NOT_FOUND) {
    refreshPluginStarterCards();
    return PLUGIN_CARD_GONE_BODY_KEY;
  }
  return PLUGIN_CARD_FAILED_BODY_KEY;
}

/** invoke 卡：失败只提示，不填输入框（插件没说要填什么）。 */
export async function invokeStarterCard(
  card: PluginStarterCard,
  threadId: string | null,
): Promise<void> {
  try {
    const result = await invokeCard(card);
    const insert = starterInsertOf(result);
    if (insert) {
      await insertStarterChip(card, insert, threadId, onInsertFailed(card));
      return;
    }
    if (result.opens && !(await openPluginSurface(card.pluginId, result.opens, threadId))) {
      notifyPluginCardFailed(card);
    }
  } catch (error: unknown) {
    logFailure(card, "invoke", error);
    notifyPluginCardFailed(card, PLUGIN_CARD_FAILED_TITLE_KEY, failureBodyOf(error));
  }
}

/** 复核还没回来的 send 卡：等待期间（最长约 10 秒）再点不重复发。 */
const sendingCards = new Set<string>();

/** send 卡：发宿主交回的正文（不用卡上的 prompt）；被拒不发、不退成填入。 */
export async function sendStarterCard(
  card: PluginStarterCard,
  onSend: PluginCardSend,
): Promise<void> {
  const key = `${card.pluginId}\n${card.cardId}`;
  if (sendingCards.has(key)) return;
  sendingCards.add(key);
  try {
    const result = await invokeCard(card);
    if (result.sendPrompt) onSend(result.sendPrompt, card);
    else notifyPluginCardFailed(card, PLUGIN_CARD_SEND_FAILED_TITLE_KEY);
  } catch (error: unknown) {
    logFailure(card, "send", error);
    notifyPluginCardFailed(card, PLUGIN_CARD_SEND_FAILED_TITLE_KEY, failureBodyOf(error));
  } finally {
    sendingCards.delete(key);
  }
}

/** fill 卡也要调一次，宿主据此记「最近使用」；不等结果，失败只记日志。 */
function recordFillUse(card: PluginStarterCard): void {
  void invokeCard(card).catch((error: unknown) => logFailure(card, "fill", error));
}

export type PluginCardSend = (prompt: string, card: PluginStarterCard) => void;

export interface PluginCardClickDeps {
  threadId: string | null;
  onPick: (text: string) => void;
  /** 把 send 卡的正文当作用户消息发出；缺省时 send 卡按 fill 处理。 */
  onSend?: PluginCardSend;
}

export function handlePluginCardClick(card: PluginStarterCard, deps: PluginCardClickDeps): void {
  const action = clickActionOf(card, Boolean(deps.onSend));
  const chip = action === PLUGIN_STARTER_INSERT_ACTION ? starterCardChipOf(card) : null;
  if (chip) {
    void insertStarterChip(card, { chip }, deps.threadId, onInsertFailed(card));
    return;
  }
  if (action === "invoke") {
    void invokeStarterCard(card, deps.threadId);
    return;
  }
  if (action === "send" && deps.onSend) {
    void sendStarterCard(card, deps.onSend);
    return;
  }
  recordFillUse(card);
  deps.onPick(card.prompt);
}
