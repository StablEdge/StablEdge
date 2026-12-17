/**
 * N5、N6 远端控制渠道（系统通知方案第 2、4、9 节 R4、R5）：图形版由前端订宿主事件来提醒，终端版由宿主
 * 自己发。
 *
 * - N5 名单外的新会话等你批准（`channel_peer_pending`）：每个会话一条，tag `channel-peer:<渠道>:<会话>`，
 *   点击去远端控制页；正停在远端控制页时不提醒，打开远端控制页时撤回。
 * - N6 外部人发来的消息（`channel_inbound`）：每个渠道对话一个合并组，tag `channel:<对话 id>`。首条写
 *   「飞书 · 张三」加内容摘要；60 秒内同一对话再来，原地替换成「飞书 · 张三 发来 N 条消息」（宿主同 tag
 *   静默替换）。点击去那个对话；正看着那个对话时不提醒。
 *
 * 显示名为空时写「未知联系人」；宿主不放 `ou_xxx` 这类内部 id。图片、文件只写「[图片]」「[文件]」。
 */
import type { ChannelInboundPayload, ChannelPeerPendingPayload } from "../../generated/commands";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { threadNotifyTarget } from "../../platform/notification";
import {
  COLLEAGUE_NOTIFY_EVENT,
  colleagueNotifyRule,
} from "../collab/colleague-notify/notifyRules";
import { colleagueToastOptions } from "../collab/colleague-notify/toastOptions";
import { bumpGroup, clearGroup } from "./notifyGroups";
import { NOTIFY_PAGE, NOTIFY_PLACE_KIND } from "./notifyPlaces";
import { CHANNEL_CONTENT_KIND, CHANNEL_MERGE_WINDOW_MS, OS_NOTIFY_TAG } from "./osNotifyConstants";
import {
  contactDisplay,
  notifySnippet,
  OS_NOTIFY_I18N,
  osNotifyText,
  providerDisplay,
  type OsNotifyI18nKey,
} from "./osNotifyText";
import { channelPeerTarget } from "./osNotifyTargets";
import { REMIND_ROUTE, remindOnce, shouldRemindHere } from "./remindOnce";

const PEER_EVENT = COLLEAGUE_NOTIFY_EVENT.CHANNEL_PEER_PENDING;
const INBOUND_EVENT = COLLEAGUE_NOTIFY_EVENT.CHANNEL_INBOUND;
/** 一条一组的提醒（N5）：件数恒为 1，只为打开远端控制页时能按前缀撤回。 */
const SINGLE = 1;

const CONTENT_KEY: Readonly<Record<string, OsNotifyI18nKey>> = {
  [CHANNEL_CONTENT_KIND.IMAGE]: OS_NOTIFY_I18N.CHANNEL_INBOUND_IMAGE,
  [CHANNEL_CONTENT_KIND.FILE]: OS_NOTIFY_I18N.CHANNEL_INBOUND_FILE,
};

/** 来信正文：文字给摘要，图片、文件只写种类，其余写「[消息]」。 */
export function inboundBody(payload: ChannelInboundPayload): string {
  if (payload.content_kind === CHANNEL_CONTENT_KIND.TEXT && payload.snippet?.trim()) {
    return notifySnippet(payload.snippet);
  }
  return osNotifyText(CONTENT_KEY[payload.content_kind] ?? OS_NOTIFY_I18N.CHANNEL_INBOUND_OTHER);
}

export function inboundTitle(payload: ChannelInboundPayload, count: number): string {
  const params = {
    provider: providerDisplay(payload.provider),
    sender: contactDisplay(payload.sender_display),
    count,
  };
  return osNotifyText(
    count > SINGLE ? OS_NOTIFY_I18N.CHANNEL_INBOUND_MANY : OS_NOTIFY_I18N.CHANNEL_INBOUND_ONE,
    params,
  );
}

export function peerTitle(payload: ChannelPeerPendingPayload): string {
  return osNotifyText(OS_NOTIFY_I18N.CHANNEL_PEER_TITLE, {
    provider: providerDisplay(payload.provider),
    peer: contactDisplay(payload.peer_display),
  });
}

export async function remindChannelPeer(payload: ChannelPeerPendingPayload): Promise<void> {
  if (!shouldRemindHere() || !colleagueNotifyRule(PEER_EVENT).toast) return;
  const tag = OS_NOTIFY_TAG.channelPeer(payload.provider, payload.peer_id);
  const target = channelPeerTarget(payload.provider, payload.peer_id);
  const now = Date.now();
  bumpGroup({ tag, by: SINGLE, now, target, clearOnForeground: false });
  const route = await remindOnce({
    place: { kind: NOTIFY_PLACE_KIND.PAGE, page: NOTIFY_PAGE.REMOTE_CONTROL },
    title: peerTitle(payload),
    body: osNotifyText(OS_NOTIFY_I18N.CHANNEL_PEER_BODY),
    target,
    options: colleagueToastOptions(PEER_EVENT, { dedupeKey: tag, tag }),
    strip: {
      key: tag,
      kind: PEER_EVENT,
      source: payload.peer_display.trim(),
      text: providerDisplay(payload.provider),
      at: now,
      stamp: tag,
    },
  });
  if (route === REMIND_ROUTE.WATCHING) clearGroup(tag);
}

export async function remindChannelInbound(payload: ChannelInboundPayload): Promise<void> {
  if (!shouldRemindHere() || !colleagueNotifyRule(INBOUND_EVENT).toast) return;
  const tag = OS_NOTIFY_TAG.channel(payload.thread_id);
  const target = threadNotifyTarget(payload.thread_id);
  const now = Date.now();
  const count = bumpGroup({
    tag,
    by: SINGLE,
    now,
    target,
    clearOnForeground: true,
    windowMs: CHANNEL_MERGE_WINDOW_MS,
  });
  const body = inboundBody(payload);
  const route = await remindOnce({
    place: { kind: NOTIFY_PLACE_KIND.THREAD, threadId: payload.thread_id },
    title: inboundTitle(payload, count),
    body,
    target,
    // 合并组每条的去重键都不同（同 tag 原地替换），不能按 tag 去重。
    options: colleagueToastOptions(INBOUND_EVENT, { dedupeKey: `${tag}:${now}`, tag }),
    strip: {
      key: tag,
      kind: INBOUND_EVENT,
      source: payload.sender_display.trim(),
      text: body,
      at: now,
      stamp: `${tag}:${now}`,
    },
  });
  if (route === REMIND_ROUTE.WATCHING) clearGroup(tag);
}

/** 订渠道的两个事件；返回取消函数。 */
export function watchChannelEvents(): () => void {
  const offs = [
    listenHostEvent(EVENT.HOST.CHANNEL_PEER_PENDING, (event) => {
      void remindChannelPeer(event.payload);
    }),
    listenHostEvent(EVENT.HOST.CHANNEL_INBOUND, (event) => {
      void remindChannelInbound(event.payload);
    }),
  ];
  return () => {
    for (const off of offs) void off.then((unlisten) => unlisten()).catch(() => undefined);
  };
}
