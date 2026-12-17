/**
 * 手机随行的业务桥（docs/手机随行配对方案.md §6）。
 *
 * 宿主只负责配对、鉴权与转发；手机发来的业务帧以 `mobile_inbound` 到这里，按**桌面本人操作**
 * 的同一条路执行——发消息走 `sendMessage`、审批走 `submitToolApproval`、回答走
 * `submitQuestionAnswer`、停止走 `stopStreaming`。所以手机上的操作和坐在电脑前完全一样：
 * 桌面当前的模式与权限照常生效，该弹的审批照常弹，手机只是多了一个处理它的地方。
 *
 * 反方向：订阅 chatStore，有设备在线时把对话摘要与待处理项的变化推给手机。
 *
 * 只在主窗口运行：宿主事件是广播，多个窗口都处理会让一条消息发两遍。
 */
import { ackMobile, getMobileStatus, type MobileAck } from "../../api/mobile";
import type { MobileInboundPayload } from "../../generated/commands";
import { EVENT } from "../../platform/events";
import { listenHostEvent, type UnlistenFn } from "../../platform/listen";
import { logger } from "../../platform/log";
import { isMainWindow } from "../../platform/windowIdentity";
import { useChatStore } from "../../stores/chatStore";
import { useModelStore } from "../../stores/modelStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { useSidebarFolderStore } from "../chat/sidebarFolders/sidebarFolderStore";
import { changedProjects, currentProjects, resetOrganizeForTest } from "./bridgeProjects";
import { handleMore } from "./bridgeRoutes";
import { ACK, fail, logInbound, str, type Body } from "./bridgeAck";
import {
  applySendSetting,
  handleModels,
  modelCatalogReady,
  parseSendSetting,
} from "./bridgeModels";
import { useBackgroundSubagentStore } from "../background-subagents/backgroundSubagentStore";
import { hydrateUsage, refreshTerminals } from "./bridgeActivity";
import { applyPluginSwitches, handleCapabilities, handlePluginToggle } from "./bridgeCapabilities";
import { refreshNotifyArmed, scheduleNotifyCheck, stopNotify } from "./bridgeNotify";
import {
  appendFor,
  cancelAppendTick,
  resetAppendForTest,
  runEnded,
  scheduleAppendTick,
} from "./bridgeAppend";
import { declinedByPhone, needFrames } from "./bridgeNeeds";
import { nextDeadline, resetTimeoutForTest } from "./bridgeTimeout";
import { resetDecisionsForTest, watchDecisions } from "./bridgeDecisions";
import { handleResolve } from "./bridgeResolve";
import { listenPhoneCards, resetPhoneFormsForTest, syncPhoneForms } from "./bridgePhoneCards";
import { useCardTimeoutStore } from "../../stores/cardTimeoutStore";
import { watchSummaryStores } from "./bridgeStores";
import { buildTurn, queueWhileBusy, watchQueues } from "./bridgeQueue";
import {
  deltaTargets,
  handleThinking,
  pruneViewing,
  resetThinkingForTest,
  setViewing,
  takeTailHeld,
} from "./bridgeThinking";
import { handleEdit, handleFork, handleStop, parseSend, sendTurn, sentAck } from "./bridgeSend";
import { handlePreview } from "./bridgePreview";
import { resetPhaseGateForTest, takePhaseHeld } from "./bridgePhase";
import { currentView, findThread, isBusy, messagesKey, segmentsOf } from "./bridgeView";
import type { MobileNeed } from "./snapshot";
import { closeDetail, openDetail, pushDetail, resetDetailForTest } from "./bridgeDetail";
import type { DetailPort } from "./bridgeDetail";
import * as host from "./bridgeHost";
import { hostProjection } from "./projectionSource";

/** 对话状态变化合并推送的间隔：流式 token 每几十毫秒就换一次 segments。 */
const FLUSH_MS = 500;
const SEEN_MESSAGE_LIMIT = 200;
/** 终端名单的拉取间隔（只看开关与退出码，不带输出）。 */
const TERMINAL_POLL_MS = 5_000;

type BridgeState = {
  cursor: number;
  online: Set<string>;
  conversations: Map<string, string>;
  needs: Map<string, MobileNeed>;
  /** 手机打开着 / 发过消息的对话：消息变了给在看的设备推明细（bridgeDetail.ts）。 */
  watched: Map<string, string>;
  /** client_msg_id → 落到的对话；重发直接回同一结果。 */
  sent: Map<string, string>;
  /** 由手机处理掉的待处理项，`need.closed` 据此标 `by: "phone"`。 */
  resolvedByPhone: Set<string>;
  inflight: Set<string>;
  timer: ReturnType<typeof setTimeout> | null;
  /** 最早一张限时卡到点（加余量）时再 flush 一次，把它当 need.closed(expired) 推出去。 */
  expiryTimer: ReturnType<typeof setTimeout> | null;
};

const bridge: BridgeState = {
  cursor: 0,
  online: new Set(),
  conversations: new Map(),
  needs: new Map(),
  watched: new host.ReportingMap(),
  sent: new Map(),
  resolvedByPhone: new host.ReportingSet("resolved_by_phone"),
  inflight: new Set(),
  timer: null,
  expiryTimer: null,
};

const nextCursor = () => ++bridge.cursor;
const push = host.pushToPhone; // 宿主投影时由宿主推，窗口不推。

function snapshotBody() {
  const view = currentView();
  return {
    cursor: nextCursor(),
    projects: currentProjects(),
    conversations: view.conversations,
    needs: view.needs,
    // 超出字节预算没带上的待处理项数，手机提示「还有 N 项在电脑上」；没有时不带。
    ...(view.needs_dropped > 0 ? { needs_dropped: view.needs_dropped } : {}),
  };
}

/** 以当前视图为基线，之后的增量从这里算起。 */
function resetBaseline(): void {
  const view = currentView();
  bridge.conversations = new Map(view.conversations.map((item) => [item.id, JSON.stringify(item)]));
  bridge.needs = new Map(view.needs.map((need) => [need.id, need]));
}

// ── 推给手机 ────────────────────────────────────────────────

async function sendSnapshot(deviceId: string): Promise<void> {
  if (hostProjection()) return host.hostSnapshot(deviceId); // 宿主投影时交给宿主发全量。
  // 先把积压的增量推给所有人，再以当前视图为基线给这一台发全量，基线对所有设备一致。
  flush();
  push(deviceId, "snapshot", snapshotBody());
  resetBaseline();
}

/**
 * 明细帧（bridgeDetail.ts）借用的桥状态：分页设备收 `conversation.turn`、旧手机收整窗，都只发给在看的设备。
 * 在线名单会整份换掉，每次现取；cursor 在这里盖，和其余帧共用一个序列。
 */
function detailPort(): DetailPort {
  const send: DetailPort["send"] = (deviceId, kind, body) =>
    host.pushToPhoneDelivered(deviceId, kind, { cursor: nextCursor(), ...body });
  return { online: bridge.online, watched: bridge.watched, send };
}

/** 只是最后一条回复变长：发 `conversation.append`。发了返回 true。 */
function pushAppend(threadId: string): boolean {
  const body = appendFor(threadId, segmentsOf(threadId));
  if (!body) return false;
  push(null, "conversation.append", { cursor: nextCursor(), conversation_id: threadId, ...body });
  bridge.watched.set(threadId, messagesKey(threadId));
  return true;
}

/** 每 200ms：在跑的、被看着的对话有增量就先发，不等 500ms 的整体 flush。 */
function scheduleAppend(): void {
  if (bridge.online.size === 0) return;
  scheduleAppendTick(() => {
    if (bridge.online.size === 0) return;
    for (const [threadId, key] of bridge.watched) {
      if (isBusy(threadId) && messagesKey(threadId) !== key) pushAppend(threadId);
    }
  });
}

/** 把自上次以来的变化推出去。 */
function flush(): void {
  if (bridge.timer) {
    clearTimeout(bridge.timer);
    bridge.timer = null;
  }
  if (bridge.online.size === 0) return;
  const view = currentView();
  const known = new Set(useChatStore.getState().threads.map((thread) => thread.id));

  const nextConversations = new Map<string, string>();
  for (const conversation of view.conversations) {
    const json = JSON.stringify(conversation);
    nextConversations.set(conversation.id, json);
    const changed = bridge.conversations.get(conversation.id) !== json;
    for (const target of deltaTargets(conversation, changed, bridge.online)) {
      push(target.deviceId, "conversation.delta", {
        cursor: nextCursor(),
        conversation: target.conversation,
      });
    }
  }
  for (const id of bridge.conversations.keys()) {
    if (!known.has(id))
      push(null, "conversation.removed", { cursor: nextCursor(), conversation_id: id });
  }
  bridge.conversations = nextConversations;
  // phase 变化被限流压住了：稍后再刷一次，把最新阶段补上。
  if (takePhaseHeld() || takeTailHeld()) scheduleFlush();
  const projects = changedProjects();
  if (projects) push(null, "projects.changed", { cursor: nextCursor(), projects });

  const byPhone = (id: string) => bridge.resolvedByPhone.delete(id);
  for (const [kind, body] of needFrames(bridge.needs, view.needs, byPhone)) {
    push(null, kind, { cursor: nextCursor(), ...body });
  }
  bridge.needs = new Map(view.needs.map((need) => [need.id, need]));
  scheduleExpiry(view.needs);
  syncPhoneForms(view.needs);

  for (const [threadId, key] of bridge.watched) {
    if (!known.has(threadId)) {
      bridge.watched.delete(threadId);
      continue;
    }
    // 刚停下：补推一次整窗对账。否则只是最后一条变长就发增量。
    const ended = runEnded(threadId);
    if (!ended && messagesKey(threadId) === key) continue;
    if (!ended && pushAppend(threadId)) continue;
    pushDetail(detailPort(), threadId);
  }
}

function scheduleFlush(): void {
  host.scheduleHostInput(); // 宿主投影时 bridge.online 始终为空，下面不会排 flush。
  if (bridge.online.size === 0 || bridge.timer) return;
  bridge.timer = setTimeout(flush, FLUSH_MS);
}

/** 限时卡到点时桌面这一轮可能还在跑，聊天记录不变就不会触发 flush，这里按最早的截止时间定一次。 */
function scheduleExpiry(needs: Parameters<typeof nextDeadline>[0]): void {
  if (bridge.expiryTimer) {
    clearTimeout(bridge.expiryTimer);
    bridge.expiryTimer = null;
  }
  const at = nextDeadline(needs);
  if (at == null || bridge.online.size === 0) return;
  bridge.expiryTimer = setTimeout(
    () => {
      bridge.expiryTimer = null;
      flush();
    },
    Math.max(0, at - Date.now()),
  );
}

// ── 手机发来的帧 ────────────────────────────────────────────

function rememberSent(clientId: string, threadId: string): void {
  bridge.sent.set(clientId, threadId);
  if (bridge.sent.size > SEEN_MESSAGE_LIMIT) {
    const oldest = bridge.sent.keys().next().value;
    if (oldest !== undefined) bridge.sent.delete(oldest);
  }
}

async function handleSend(body: Body): Promise<MobileAck> {
  const parsed = parseSend(body);
  if ("ok" in parsed) return parsed;
  const { clientId } = parsed;
  const repeated = bridge.sent.get(clientId);
  if (repeated) return { ok: true, body: { conversation_id: repeated } };

  let threadId = str(body.conversation_id);
  if (threadId && !findThread(threadId)) return fail(ACK.NOT_FOUND);
  if (body.model_key != null || body.effort != null) await modelCatalogReady();
  const setting = parseSendSetting(body, threadId || null);
  if ("ok" in setting) return setting;
  if (threadId) {
    if (isBusy(threadId)) {
      return queueWhileBusy(threadId, body, parsed, setting, {
        remember: () => rememberSent(parsed.clientId, threadId),
        forget: () => bridge.sent.delete(parsed.clientId),
        queued: () => {
          bridge.watched.set(threadId, "");
          scheduleFlush();
        },
      });
    }
  } else {
    const target = (body.target ?? {}) as Body;
    const projectId = str(target.project_id) || null;
    const workspaces = useWorkspaceStore.getState().state?.workspaces ?? [];
    if (projectId && !workspaces.some((workspace) => workspace.uuid === projectId)) {
      return fail(ACK.NOT_FOUND, "project not found");
    }
    threadId = useChatStore.getState().createThread(projectId);
    applyPluginSwitches(threadId, body.plugins);
  }
  // 先记下：发送等落盘期间手机重发，也不会再建一条对话。
  rememberSent(clientId, threadId);
  const refused = await applySendSetting(threadId, setting);
  if (refused) {
    bridge.sent.delete(clientId);
    scheduleFlush();
    return refused;
  }
  const turn = await buildTurn(threadId, body, parsed);
  if ("ok" in turn) {
    bridge.sent.delete(clientId);
    return turn;
  }
  if (!(await sendTurn(threadId, turn.content, turn.extras))) {
    bridge.sent.delete(clientId);
    return fail(ACK.REJECTED, "desktop did not accept the message");
  }
  bridge.watched.set(threadId, "");
  hydrateUsage(threadId);
  scheduleFlush();
  return sentAck(threadId, parsed.quotes);
}

/** 编辑 / 分叉会改动对话列表与消息：完成后立刻排一次推送，新对话也开始跟踪消息。 */
async function withFlush(pending: Promise<MobileAck>): Promise<MobileAck> {
  const ack = await pending;
  const id = ack.ok ? str((ack.body as Body | undefined)?.conversation_id) : "";
  if (id) {
    bridge.watched.set(id, "");
    hydrateUsage(id);
  }
  scheduleFlush();
  return ack;
}

async function handleOpen(deviceId: string, body: Body): Promise<MobileAck> {
  const threadId = str(body.conversation_id);
  if (!findThread(threadId)) return fail(ACK.NOT_FOUND);
  // 分页打开：历史轮次手机自己向宿主要（宿主读库），不把整条对话读进 WebView，也不推整窗。
  const paged = body.paged === true;
  if (!paged) await useChatStore.getState().ensureThreadHydrated(threadId);
  // 桌面没打开过的对话没有用量：补拉，到了随 conversation.delta 推。
  hydrateUsage(threadId);
  setViewing(deviceId, threadId);
  if (hostProjection()) await host.hostOpen(deviceId, threadId);
  else openDetail(detailPort(), deviceId, threadId, paged);
  return { ok: true };
}

export async function handleInbound(payload: MobileInboundPayload): Promise<MobileAck> {
  const body = (payload.body && typeof payload.body === "object" ? payload.body : {}) as Body;
  switch (payload.type) {
    case "sync":
      await sendSnapshot(payload.device_id);
      return { ok: true };
    case "conversation.open":
      return handleOpen(payload.device_id, body);
    case "message.send":
      return handleSend(body);
    case "message.edit":
      return withFlush(handleEdit(body));
    case "conversation.fork":
      return withFlush(handleFork(body));
    case "need.resolve":
      return handleResolve(body, { ...bridge, scheduleFlush }); // 共用 inflight / resolvedByPhone
    case "turn.stop":
      return withFlush(Promise.resolve(handleStop(body)));
    case "models.list":
      return handleModels(body);
    case "capabilities.list":
      return handleCapabilities(body);
    case "plugin.toggle":
      return handlePluginToggle(body);
    case "message.thinking":
      return handleThinking(body);
    case "attachment.preview":
      return handlePreview(body);
    case "conversation.close":
      host.hostClose(payload.device_id, str(body.conversation_id)); // 内含 clearViewing
      closeDetail(detailPort(), payload.device_id, str(body.conversation_id));
      return { ok: true };
    default:
      return handleMore(payload.type, body, withFlush, payload.device_id);
  }
}

async function refreshOnline(): Promise<void> {
  const status = await getMobileStatus();
  const now = new Set(status.devices.filter((device) => device.online).map((d) => d.device_id));
  const arrived = [...now].filter((id) => !bridge.online.has(id));
  if (bridge.online.size === 0 && now.size > 0) resetBaseline();
  bridge.online = now;
  pruneViewing(now);
  if (now.size === 0) bridge.watched.clear();
  // 刚连上的手机直接给一份全量，不必等它先发 sync；先读到卡片限时设置，need 的 untimed 才准。
  if (arrived.length > 0) await useCardTimeoutStore.getState().ensureLoaded();
  for (const deviceId of arrived) await sendSnapshot(deviceId);
}

/** 装上手机桥；返回卸载函数。非主窗口什么也不做。 */
export function installMobileBridge(): UnlistenFn {
  if (!isMainWindow()) return () => undefined;
  let disposed = false;
  // 模型目录 / 对话模型变了也要推：对话摘要里带着 model_key / effort。
  // 子代理后台名单与终端名单进 activity 摘要；终端 store 不自己轮询，有手机在线时桥自己拉。
  const terminalTimer = setInterval(() => {
    if (bridge.online.size === 0 && !host.hostOnline()) return;
    refreshTerminals()
      .then((changed) => changed && scheduleFlush())
      .catch((error) => logger.debug("[mobile] terminal list failed", error));
  }, TERMINAL_POLL_MS);
  const unlistens: UnlistenFn[] = [
    useChatStore.subscribe(scheduleFlush),
    useChatStore.subscribe(scheduleAppend),
    useChatStore.subscribe(scheduleNotifyCheck),
    stopNotify,
    useModelStore.subscribe(scheduleFlush),
    useWorkspaceStore.subscribe(scheduleFlush),
    useSidebarFolderStore.subscribe(scheduleFlush),
    useBackgroundSubagentStore.subscribe(scheduleFlush),
    useCardTimeoutStore.subscribe(scheduleFlush),
    // 待确定表：启动时读一次，变了重算待处理项并检查推送。
    watchDecisions(() => {
      scheduleFlush();
      scheduleNotifyCheck();
    }),
    ...watchSummaryStores(scheduleFlush),
    watchQueues(),
    () => clearInterval(terminalTimer),
  ];
  void (async () => {
    const { online, own: hostOwn } = await host.installHostSide(refreshOnline);
    const inbound = await listenHostEvent(EVENT.HOST.MOBILE_INBOUND, (event) => {
      const payload = event.payload;
      handleInbound(payload)
        .catch((error): MobileAck => {
          logger.error("[mobile] inbound frame failed", error);
          return fail(ACK.INTERNAL);
        })
        .then((a) => ackMobile(payload.device_id, payload.frame_id, logInbound(payload.type, a)))
        .catch((error) => logger.warn("[mobile] ack failed", error));
    });
    const armNotify = () =>
      refreshNotifyArmed().catch((error) => logger.debug("[mobile] push status failed", error));
    const devices = await listenHostEvent(EVENT.HOST.MOBILE_DEVICES_CHANGED, () => {
      online().catch((error) => logger.warn("[mobile] status failed", error));
      void armNotify();
    });
    const secret = await listenPhoneCards(bridge.resolvedByPhone);
    const own = [inbound, devices, secret, ...hostOwn];
    if (disposed) return own.forEach((unlisten) => unlisten());
    unlistens.push(...own);
    online().catch((error) => logger.warn("[mobile] status failed", error));
    void armNotify();
    scheduleNotifyCheck();
  })();
  return () => {
    disposed = true;
    if (bridge.timer) clearTimeout(bridge.timer);
    if (bridge.expiryTimer) clearTimeout(bridge.expiryTimer);
    cancelAppendTick();
    bridge.timer = null;
    bridge.expiryTimer = null;
    unlistens.forEach((unlisten) => unlisten());
  };
}

/** 测试用：清空桥的进程内状态。 */
export function resetMobileBridgeForTest(online: string[] = []): void {
  bridge.cursor = 0;
  bridge.online = new Set(online);
  bridge.conversations.clear();
  bridge.needs.clear();
  bridge.watched.clear();
  bridge.sent.clear();
  bridge.resolvedByPhone.clear();
  declinedByPhone.clear();
  resetPhoneFormsForTest();
  resetDecisionsForTest();
  bridge.inflight.clear();
  resetPhaseGateForTest();
  resetThinkingForTest();
  resetDetailForTest();
  resetAppendForTest();
  resetOrganizeForTest();
  resetTimeoutForTest();
  host.resetBridgeHostForTest();
  if (bridge.timer) clearTimeout(bridge.timer);
  bridge.timer = null;
  if (bridge.expiryTimer) clearTimeout(bridge.expiryTimer);
  bridge.expiryTimer = null;
}
