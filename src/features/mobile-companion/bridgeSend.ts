/**
 * 手机发起的「发出一轮」：新消息、编辑重发（message.edit）与分叉（conversation.fork）。
 *
 * 都走桌面本人操作的同一条路：新消息 `sendMessage`，编辑 `branchAndResend`（与点用户气泡编辑后
 * 发送相同：从这条消息起截断并重跑），分叉 `forkThread`（与回复气泡上的「分叉」相同）。
 */
import type { MobileAck } from "../../api/mobile";
import type { ChatSegment } from "../../entities/chat/types";
import type { SendMessageOptions } from "../../entities/chat/segmentTypes";
import { lastAssistantTurnId, threadForkBlocker } from "../../stores/chatActions/threadForkAction";
import { useChatStore } from "../../stores/chatStore";
import {
  resolveThreadModelKey,
  resolveThreadThinking,
  useModelStore,
} from "../../stores/modelStore";
import { resolveThreadEffort } from "../../stores/threadEffort";
import { serializeFileMarker } from "../../components/Chat/chatInput/fileMarker";
import { imageMediaTypeOfName } from "../../components/Chat/modelImageMedia";
import { copyLocalAttachment } from "../chat/composer/copyLocalAttachment";
import { bindingsForThread } from "../plugin-workspace/agentBindings";
import { ACK, DEFAULT_CHAT_MODE, fail, str, type Body } from "./bridgeAck";
import { skillsIn } from "./bridgeCapabilities";
import { applySendSetting, parseSendSetting } from "./bridgeModels";
import { quoteMarkers } from "./bridgeQuote";
import { findThread, isBusy, segmentsOf } from "./bridgeView";
import { fileMarkersOf, mimeOf, placeFiles, rememberAttachmentSize } from "./messageAttachments";

/** 手机发来的一条消息正文上限。 */
export const MAX_SEND_CHARS = 20_000;
/** 发送在这段时间内既没落盘也没被拒，按失败回执（手机可以重试，client_msg_id 去重）。 */
const SEND_TIMEOUT_MS = 30_000;

type SendOptions = Omit<SendMessageOptions, "content">;

/** 发送时附带的东西：编辑重发的回合、附件里的图片、点名的技能。 */
export type SendExtras = {
  editTurnId?: string;
  imageAttachments?: SendMessageOptions["imageAttachments"];
  explicitSkills?: string[];
  /** 续跑（§6.16）：不写用户消息，按桌面恢复卡的参数发。 */
  resume?: Pick<SendOptions, "resume" | "harnessResume" | "chatMode" | "modelKey">;
};

/** 宿主收好的手机文件（`message.send` 的 `attachments` 已由宿主换成这个形状）。 */
type ReceivedFile = { file_id: string; name: string; mime: string; size: number; path: string };

const isReceivedFile = (value: unknown): value is ReceivedFile =>
  Boolean(value) && typeof value === "object" && typeof (value as ReceivedFile).path === "string";

/**
 * 把手机传来的文件拷进对话附件目录（与桌面拖入图片同一个 `chat_attachment_copy_local`），
 * 返回要拼进正文的 `<file:…>` 标记和图片附件，效果等同在输入框里附上这些文件。
 */
export type Attached = {
  /** 按手机传来的顺序。 */
  markers: string[];
  /** file_id → 标记：正文里的 `<file:{file_id}>` 换成它。 */
  byId: Map<string, string>;
  images: NonNullable<SendExtras["imageAttachments"]>;
};

export async function attachFiles(threadId: string, raw: unknown): Promise<Attached> {
  const files = Array.isArray(raw) ? raw.filter(isReceivedFile) : [];
  const markers: string[] = [];
  const byId = new Map<string, string>();
  const images: Attached["images"] = [];
  for (const file of files) {
    const record = await copyLocalAttachment(file.path, file.name, threadId);
    const marker = serializeFileMarker({
      id: record.id,
      name: file.name,
      path: record.stored_path,
    });
    markers.push(marker);
    byId.set(file.file_id, marker);
    rememberAttachmentSize(record.stored_path, file.size);
    if (record.is_image) {
      images.push({
        path: record.stored_path,
        name: file.name,
        mime_type: imageMediaTypeOfName(file.name),
      });
    }
  }
  return { markers, byId, images };
}

/**
 * 发出去的正文：引用标记在最前；正文里的 `<file:{id}>` 原地换成附件标记，没写占位符的新附件放开头，
 * 不认识的占位符删掉。`kept` 是编辑时原消息里的附件（只在正文里引用了才保留）。
 */
export function composeContent(
  text: string,
  quote: string,
  attached: Pick<Attached, "markers" | "byId">,
  kept: ReadonlyMap<string, string> = new Map(),
): string {
  const known = new Map([...kept, ...attached.byId]);
  // 与原来一样：引用与没写位置的附件同在第一行（空格隔开），正文另起一行。
  return placeFiles(text, known, [quote, ...attached.markers].filter(Boolean));
}

/** 编辑时原消息里的附件：按标记 id 或下标（推给手机的 `<file:{i}>`）都能引用。 */
function keptFiles(content: string): { byId: Map<string, string>; images: Attached["images"] } {
  const byId = new Map<string, string>();
  const images: Attached["images"] = [];
  fileMarkersOf(content).forEach((file, index) => {
    byId.set(file.id, file.marker);
    byId.set(String(index), file.marker);
    const mime = mimeOf(file.name, file.directory);
    if (mime.startsWith("image/"))
      images.push({ path: file.path, name: file.name, mime_type: mime });
  });
  return { byId, images };
}

/**
 * 按这条对话在桌面上的当前模型 / 档位 / 模式 / 插件发出一轮，用户消息落盘才算成功。
 * `extras.editTurnId` 给了就是编辑重发：从那条用户消息起截断后再发。
 */
export function sendTurn(
  threadId: string,
  text: string,
  extras: SendExtras = {},
): Promise<boolean> {
  const { editTurnId, imageAttachments, explicitSkills, resume } = extras;
  const chat = useChatStore.getState();
  const models = useModelStore.getState();
  const modelKey = resume?.modelKey || resolveThreadModelKey(models, threadId);
  const pluginBindings = bindingsForThread(threadId);
  return new Promise((resolve) => {
    let settled = false;
    const settle = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => settle(false), SEND_TIMEOUT_MS);
    const options: SendOptions = {
      threadId,
      chatMode: chat.modeByThread[threadId] || DEFAULT_CHAT_MODE,
      enableThinking: resolveThreadThinking(models, threadId),
      reasoningEffort: resolveThreadEffort(models, threadId, modelKey) ?? undefined,
      pluginBindings: pluginBindings.length > 0 ? pluginBindings : undefined,
      imageAttachments: imageAttachments?.length ? imageAttachments : undefined,
      explicitSkills: explicitSkills?.length ? explicitSkills : undefined,
      ...resume,
      modelKey,
      onUserSegmentSaved: () => settle(true),
      onRejected: () => settle(false),
      isAbandoned: () => settled,
    };
    const sending = editTurnId
      ? chat.branchAndResend(editTurnId, text, options)
      : chat.sendMessage({ ...options, content: text });
    void Promise.resolve(sending).catch(() => settle(false));
  });
}

function findSegment(threadId: string, messageId: string): ChatSegment | undefined {
  return segmentsOf(threadId)?.find((segment) => segment.id === messageId);
}

const isOwnMessage = (segment: ChatSegment) =>
  segment.segType === "user" && !segment.metadata?.systemOrigin && !segment.metadata?.peerMessages;

/** message.edit：与桌面编辑用户气泡后发送相同——从这条消息起截断，用新正文重跑。 */
/**
 * 侧栏「分叉对话」/「分叉到独立工作树」：复制到最后一个已结束的 Agent 回合（还在生成的那轮不算）。
 * 失败原因桌面写在父对话的错误提示里，这里转给手机。
 */
export async function forkWhole(threadId: string, worktree: boolean): Promise<MobileAck> {
  const thread = findThread(threadId);
  if (!thread) return fail(ACK.NOT_FOUND);
  if (worktree && !thread.workspaceUuid) {
    return fail(ACK.BAD_REQUEST, "only project conversations can fork into a worktree");
  }
  await useChatStore.getState().ensureThreadHydrated(threadId);
  const state = useChatStore.getState();
  const anchor = lastAssistantTurnId(
    state.segmentsByThread[threadId] ?? [],
    state.streamingByThread[threadId]?.turnId,
  );
  if (!anchor) return fail(ACK.BAD_REQUEST, "there is no finished Agent reply to fork from");
  const blocker = threadForkBlocker(state, threadId, anchor);
  if (blocker) return fail(ACK.BAD_REQUEST, FORK_REASON[blocker] ?? blocker);
  const forked = await state.forkThread(
    threadId,
    anchor,
    worktree ? { worktree: true } : undefined,
  );
  if (forked) return { ok: true, body: { conversation_id: forked } };
  const notice = useChatStore.getState().errorNoticeByThread[threadId];
  return fail(ACK.BAD_REQUEST, notice?.detail.message || "the desktop could not fork it");
}

/**
 * `message.send` 的基本校验。只发附件 / 引用、不写字也行（与桌面输入框一致，正文只有标记）；
 * 什么都没有、缺 client_msg_id、超长都回 bad_request。
 */
export function parseSend(
  body: Body,
):
  | MobileAck
  | { text: string; clientId: string; quote: string; quotes: number; hasFiles: boolean } {
  const text = str(body.text).trim();
  const clientId = str(body.client_msg_id);
  const quoted = quoteMarkers(body);
  if (quoted === null) return fail(ACK.NOT_FOUND, "quoted conversation not found");
  const { marker: quote, count: quotes } = quoted;
  const hasFiles = Array.isArray(body.attachments) && body.attachments.length > 0;
  if ((!text && !hasFiles && !quote) || !clientId || text.length > MAX_SEND_CHARS) {
    return fail(ACK.BAD_REQUEST);
  }
  return { text, clientId, quote, quotes, hasFiles };
}

/**
 * `message.send` 成功的回执。引用了对话就带上个数：手机托盘里放了多个、回执却没有 `quotes`，
 * 就是旧电脑只认了第一个。`more` 是回执里的其余字段（忙时排队的 `queued`）。
 */
export function sentAck(threadId: string, quotes: number, more: Body = {}): MobileAck {
  const body = { conversation_id: threadId, ...more };
  return { ok: true, body: quotes > 0 ? { ...body, quotes } : body };
}

/** `turn.stop`：与桌面点停止同一条路；调用方随后排一次推送。 */
export function handleStop(body: Body): MobileAck {
  const threadId = str(body.conversation_id);
  if (!findThread(threadId)) return fail(ACK.NOT_FOUND);
  const running = Boolean(useChatStore.getState().streamingByThread[threadId]);
  if (running) useChatStore.getState().stopStreaming(threadId, "user_stop");
  return { ok: true, body: { stopped: running } };
}

export async function handleEdit(body: Body): Promise<MobileAck> {
  const threadId = str(body.conversation_id);
  const messageId = str(body.message_id);
  const text = str(body.text).trim();
  const hasFiles = Array.isArray(body.attachments) && body.attachments.length > 0;
  if ((!text && !hasFiles) || text.length > MAX_SEND_CHARS)
    return fail(ACK.BAD_REQUEST, "text is empty or too long");
  if (!findThread(threadId)) return fail(ACK.NOT_FOUND);
  await useChatStore.getState().ensureThreadHydrated(threadId);
  const segment = findSegment(threadId, messageId);
  if (!segment) return fail(ACK.NOT_FOUND, "message not found");
  if (!isOwnMessage(segment)) return fail(ACK.BAD_REQUEST, "only your own messages can be edited");
  if (isBusy(threadId)) return fail(ACK.BUSY, "conversation is still answering");
  const setting = parseSendSetting(body, threadId);
  if ("ok" in setting) return setting;
  const refused = await applySendSetting(threadId, setting);
  if (refused) return refused;
  const kept = keptFiles(segment.content);
  let attached: Attached = { markers: [], byId: new Map(), images: [] };
  try {
    if (hasFiles) attached = await attachFiles(threadId, body.attachments);
  } catch {
    return fail(ACK.INTERNAL, "could not attach the files");
  }
  const content = composeContent(text, "", attached, kept.byId);
  if (!content) return fail(ACK.BAD_REQUEST, "text is empty or too long");
  const sentPaths = new Set(fileMarkersOf(content).map((file) => file.path));
  const keptImages = kept.images.filter((image) => sentPaths.has(image.path));
  const ok = await sendTurn(threadId, content, {
    editTurnId: segment.turnId,
    imageAttachments: [...keptImages, ...attached.images],
    explicitSkills: await skillsIn(text, body.skills),
  });
  return ok ? { ok: true, body: { conversation_id: threadId } } : fail(ACK.REJECTED);
}

const FORK_REASON: Record<string, string> = {
  channel: "channel conversations cannot be forked",
  task: "task-mode conversations cannot be forked",
  streaming: "this reply is still being written",
  activePlan: "a complex task is still running in this range",
  missing: "conversation not found",
};

/** conversation.fork：与回复气泡上的「分叉」相同——复制到这条回复为止，开成新对话。 */
export async function handleFork(body: Body): Promise<MobileAck> {
  const threadId = str(body.conversation_id);
  const messageId = str(body.message_id);
  if (!findThread(threadId)) return fail(ACK.NOT_FOUND);
  if (!messageId) return forkWhole(threadId, false);
  const chat = useChatStore.getState();
  await chat.ensureThreadHydrated(threadId);
  const segment = findSegment(threadId, messageId);
  if (!segment) return fail(ACK.NOT_FOUND, "message not found");
  if (segment.role !== "assistant" || !segment.turnId) {
    return fail(ACK.BAD_REQUEST, "fork from an Agent reply");
  }
  const blocker = threadForkBlocker(useChatStore.getState(), threadId, segment.turnId);
  if (blocker) return fail(ACK.BAD_REQUEST, FORK_REASON[blocker] ?? blocker);
  const forked = await chat.forkThread(threadId, segment.turnId);
  return forked ? { ok: true, body: { conversation_id: forked } } : fail(ACK.REJECTED);
}
