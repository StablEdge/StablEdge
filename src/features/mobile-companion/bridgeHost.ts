/**
 * 宿主投影的窗口一侧（齐5）：store 变了把整份投影输入（`bridgeInput.ts`）连同排着的手机动作
 * （`hostActions.ts`）交给宿主，宿主算帧、推给手机，推出的待处理项变了回 `mobile_bridge_needs`，
 * 这里据此同步手机表单。窗口投影（`ts`）时这里每个入口都直接返回，只在装桥时发一次
 * `release`（{@link installHostSide}）：宿主据此放下宿主投影、离线推送交回窗口，不会两边都推。
 *
 * 输入按发出顺序一份一份送（前一份回来才送下一份），宿主只认递增的 `seq`；起始值取装桥时刻的
 * 毫秒数，窗口重载后的新序号仍大于宿主记着的旧序号。链上最多一份在送、一份待送：待送的轮到时
 * 才拼输入、取动作，这期间再要送的都并进它（只送最新一份）。
 *
 * 段落没变的对话只列 id（bridgeInputTail.ts）：宿主收下才记住这次送了什么；送失败或宿主没收（返回
 * false）就忘掉，下一份整份送。
 */
import { getMobileStatus, pushToMobile, sendBridgeInput } from "../../api/mobile";
import { EVENT } from "../../platform/events";
import { listenHostEvent, type UnlistenFn } from "../../platform/listen";
import { logger } from "../../platform/log";
import { buildBridgeInput, buildHostInput } from "./bridgeInput";
import type { SentThreads } from "./bridgeInputTail";
import { syncPhoneForms } from "./bridgePhoneCards";
import type { WindowPushKind } from "./bridgePushKinds";
import { clearViewing } from "./bridgeThinking";
import { useCardTimeoutStore } from "../../stores/cardTimeoutStore";
import {
  hasPendingActions,
  reportAction,
  resetHostActionsForTest,
  takeActions,
} from "./hostActions";
import { hostProjection, loadProjectionSource, PROJECTION_SOURCE } from "./projectionSource";
import type { MobileNeed } from "./snapshot";

export { ReportingMap, ReportingSet } from "./hostActions";

/** store 变化合并送输入的间隔：比宿主 500ms 的合并推送短，宿主推的时候手里是较新的一份。 */
export const HOST_INPUT_MS = 200;

const NOTHING_SENT: SentThreads = new Map();

const host = {
  seq: Date.now(),
  online: 0,
  timer: null as ReturnType<typeof setTimeout> | null,
  chain: Promise.resolve(),
  /** 链上排着、还没开始送的那一份；再要送时并进它。 */
  queued: null as Promise<void> | null,
  /** 宿主已收下的各对话段落。 */
  sent: NOTHING_SENT,
};

/** 取消还没送的合并输入（卸载桥时）。 */
export function cancelHostInput(): void {
  if (host.timer) clearTimeout(host.timer);
  host.timer = null;
}

async function sendNow(): Promise<void> {
  host.queued = null;
  host.seq += 1;
  const actions = takeActions();
  const before = host.sent;
  // 送的路上先当宿主什么都没收：送失败就整份重来，收下了再记。
  host.sent = NOTHING_SENT;
  try {
    const { input, sent } = buildHostInput(before);
    if (await sendBridgeInput(host.seq, input, actions)) {
      host.sent = sent;
      return;
    }
    // 宿主没收：省掉过段落的那份稍后整份重送；整份的也没收（旧 seq）就等下一次变化。
    if (input.segments_unchanged.length > 0) scheduleHostInput();
  } catch (error: unknown) {
    logger.warn("[mobile] bridge input failed", error);
  }
}

/** 立即送一份输入（连同排着的动作）；宿主处理完动作才 resolve。已有一份排着没送时并进它。 */
export function sendHostInput(): Promise<void> {
  if (!hostProjection()) return Promise.resolve();
  cancelHostInput();
  if (host.queued) return host.queued;
  const queued = host.chain.then(sendNow);
  host.queued = queued;
  host.chain = queued;
  return queued;
}

/** store 变了：有手机在线（或有排着的动作）时合并成一次输入。 */
export function scheduleHostInput(): void {
  if (!hostProjection() || host.timer) return;
  if (host.online === 0 && !hasPendingActions()) return;
  host.timer = setTimeout(() => {
    host.timer = null;
    void sendHostInput();
  }, HOST_INPUT_MS);
}

/** 装桥时与设备变化时：记下在线台数，并立即送一份（宿主按连接表判定上线 / 下线）。 */
export async function refreshHostOnline(): Promise<void> {
  if (!hostProjection()) return;
  try {
    const status = await getMobileStatus();
    host.online = status.devices.filter((device) => device.online).length;
    // 先读到卡片限时设置，need 的 untimed 才准（与窗口投影的 refreshOnline 一致）。
    if (host.online > 0) await useCardTimeoutStore.getState().ensureLoaded();
  } catch (error: unknown) {
    logger.warn("[mobile] status failed", error);
  }
  await sendHostInput();
}

/** 手机发了 `sync`：记成动作交给宿主发全量，宿主处理完才 resolve。 */
export function hostSnapshot(deviceId: string): Promise<void> {
  reportAction({ type: "snapshot", device_id: deviceId });
  return sendHostInput();
}

/** 手机打开了对话：宿主据此推整窗消息，宿主处理完才 resolve。 */
export function hostOpen(deviceId: string, conversationId: string): Promise<void> {
  reportAction({ type: "open", device_id: deviceId, conversation_id: conversationId });
  return sendHostInput();
}

/** 手机关了对话：清掉这台在看的记录；宿主投影时随下一份输入告诉宿主不再给这台推它的增量。 */
export function hostClose(deviceId: string, conversationId: string): void {
  clearViewing(deviceId, conversationId);
  reportAction({ type: "close", device_id: deviceId, conversation_id: conversationId });
  scheduleHostInput();
}

/**
 * 窗口投影时把一帧推给手机（`null` 为所有在线设备）；宿主投影时由宿主推，窗口不推。
 * resolve 送达份数：推失败（如宿主白名单不收）记日志并当 0，调用方据此判断手机是否真收到。
 */
export function pushToPhoneDelivered(
  deviceId: string | null,
  kind: WindowPushKind,
  body: unknown,
): Promise<number> {
  if (hostProjection()) return Promise.resolve(0);
  return pushToMobile(deviceId, kind, body).catch((error: unknown) => {
    logger.warn(`[mobile] push ${kind} failed`, error);
    return 0;
  });
}

/** 同 {@link pushToPhoneDelivered}，不关心是否送达。 */
export function pushToPhone(deviceId: string | null, kind: WindowPushKind, body: unknown): void {
  void pushToPhoneDelivered(deviceId, kind, body);
}

/** 有手机在线（终端名单轮询等只在有人看时才做的事据此判断）。 */
export function hostOnline(): boolean {
  return hostProjection() && host.online > 0;
}

function isNeed(value: unknown): value is MobileNeed {
  if (typeof value !== "object" || value === null) return false;
  return typeof (value as { id?: unknown }).id === "string";
}

/** 订阅宿主推出的待处理项，同步手机上打开的密钥卡 / 同事卡表单。 */
export function listenHostNeeds(): Promise<UnlistenFn> {
  return listenHostEvent(EVENT.HOST.MOBILE_BRIDGE_NEEDS, (event) => {
    syncPhoneForms(event.payload.needs.filter(isNeed));
  });
}

/** 窗口投影时发一次 `release`：宿主清掉 host_mode，不再替窗口推离线提醒（输入本身宿主不看）。 */
async function releaseHost(): Promise<void> {
  host.seq += 1;
  try {
    // 宿主收到 release 只清投影、不看输入：不带对话段落，免得装桥时送一份大输入。
    await sendBridgeInput(host.seq, { ...buildBridgeInput(), threads: [] }, [{ type: "release" }]);
  } catch (error: unknown) {
    logger.warn("[mobile] bridge release failed", error);
  }
}

/** 装桥后的在线刷新与随桥卸载的函数。 */
export type HostSide = { online: () => Promise<void>; own: UnlistenFn[] };

/**
 * 装桥时读投影来源。宿主投影：在线刷新改用 {@link refreshHostOnline}（不记本地在线名单，本地
 * flush / append / 快照都不会跑），并订阅宿主推出的待处理项；窗口投影：发一次 `release`，在线刷新用
 * 窗口自己的 `refreshOnline`。改偏好后重开窗口即切换，重开时会再走一遍这里。
 */
export async function installHostSide(refreshOnline: () => Promise<void>): Promise<HostSide> {
  if ((await loadProjectionSource()) === PROJECTION_SOURCE.TS) {
    await releaseHost();
    return { online: oneAtATime(refreshOnline), own: [] };
  }
  return { online: refreshHostOnline, own: [await listenHostNeeds(), cancelHostInput] };
}

/**
 * 设备变化会连着来（Wi-Fi 切 5G：直连断开、中转连上各一次）：在线刷新一次跑完再跑下一次，
 * 晚发起的那次读到的最新状态最后落下，不会被先发起、后返回的旧结果盖掉（旧结果停在空集时整桥停推）。
 */
function oneAtATime(run: () => Promise<void>): () => Promise<void> {
  let chain: Promise<void> = Promise.resolve();
  return () => {
    const next = chain.then(run);
    chain = next.catch(() => undefined);
    return next;
  };
}

/** 测试用（连同排着的动作一起清掉）。 */
export function resetBridgeHostForTest(): void {
  cancelHostInput();
  resetHostActionsForTest();
  host.online = 0;
  host.chain = Promise.resolve();
  host.queued = null;
  host.sent = NOTHING_SENT;
}
