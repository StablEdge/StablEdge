/**
 * N4 别的对话里有问题等你回答（系统通知方案第 2、4 节）：跨对话待答列表（`pendingQuestionsStore`）里
 * 新出现的问题，每个问题一条，tag `thread-question:<问题 id>`；答了、作废了（离开列表）就撤回系统通知、
 * 移出提示条。
 *
 * 只提醒用户、主对话、从对话提的问题：卡片的只读镜像（确认卡、插件卡、同事卡）各自已有提醒，不重复。
 * 点击去问题所在的主对话；正看着那条主对话时不提醒。
 */
import type { ThreadQuestion, ThreadQuestionPendingItem } from "../../generated/commands";
import { retractDesktopNotification, threadNotifyTarget } from "../../platform/notification";
import { isMirrorQuestion } from "../../platform/threadQuestionCommands";
import {
  COLLEAGUE_NOTIFY_EVENT,
  colleagueNotifyRule,
} from "../collab/colleague-notify/notifyRules";
import { colleagueToastOptions } from "../collab/colleague-notify/toastOptions";
import { usePendingQuestionsStore } from "../issues/questions/pendingQuestionsStore";
import { createAppearWatcher } from "./appearWatcher";
import { NOTIFY_PLACE_KIND } from "./notifyPlaces";
import { OS_NOTIFY_TAG } from "./osNotifyConstants";
import { registerOsNotifyReset } from "./osNotifyReset";
import {
  notifySnippet,
  OS_NOTIFY_I18N,
  OS_NOTIFY_REUSED,
  osNotifyText,
  reusedText,
} from "./osNotifyText";
import { useOsStripStore } from "./osStripStore";
import { remindOnce, shouldRemindHere } from "./remindOnce";

const EVENT = COLLEAGUE_NOTIFY_EVENT.QUESTION_PENDING;

/** 要提醒的问题：不是卡片镜像，也不是经卡片转来的。 */
export function isRemindableQuestion(question: ThreadQuestion): boolean {
  return !isMirrorQuestion(question) && question.via_card_id === null;
}

export function questionBody(item: ThreadQuestionPendingItem): string {
  const thread = item.master_title?.trim();
  const title = item.question.title;
  return notifySnippet(
    thread ? osNotifyText(OS_NOTIFY_I18N.QUESTION_BODY, { thread, title }) : title,
  );
}

/** 提醒过的问题 → 所在主对话（撤回系统通知时要带上同一个目标）。 */
const remindedThreads = new Map<string, string>();

async function remindQuestion(item: ThreadQuestionPendingItem): Promise<void> {
  const { question } = item;
  const tag = OS_NOTIFY_TAG.threadQuestion(question.id);
  const target = threadNotifyTarget(question.master_thread_id);
  remindedThreads.set(question.id, question.master_thread_id);
  await remindOnce({
    place: { kind: NOTIFY_PLACE_KIND.THREAD, threadId: question.master_thread_id },
    title: reusedText(OS_NOTIFY_REUSED.QUESTION_TITLE),
    body: questionBody(item),
    target,
    options: colleagueToastOptions(EVENT, { dedupeKey: tag, tag }),
    strip: {
      key: tag,
      kind: EVENT,
      source: item.master_title?.trim() ?? "",
      text: question.title,
      at: question.created_at_ms,
      stamp: tag,
    },
  });
}

function forgetQuestions(ids: readonly string[]): void {
  const tags = ids.map((id) => OS_NOTIFY_TAG.threadQuestion(id));
  useOsStripStore.getState().remove(tags);
  ids.forEach((id, index) => {
    const threadId = remindedThreads.get(id);
    if (threadId === undefined) return;
    remindedThreads.delete(id);
    void retractDesktopNotification(tags[index]!, threadNotifyTarget(threadId));
  });
}

const watcher = createAppearWatcher<ThreadQuestionPendingItem>(
  (item) => item.question.id,
  (items) => {
    if (!shouldRemindHere() || !colleagueNotifyRule(EVENT).toast) return;
    for (const item of items) void remindQuestion(item);
  },
  forgetQuestions,
);

registerOsNotifyReset(() => {
  watcher.reset();
  remindedThreads.clear();
});

function observe(items: readonly ThreadQuestionPendingItem[], loaded: boolean): void {
  if (loaded) watcher.observe(items.filter((item) => isRemindableQuestion(item.question)));
}

/** 订阅待答列表；返回取消函数。 */
export function watchPendingQuestions(): () => void {
  const { items, loaded } = usePendingQuestionsStore.getState();
  observe(items, loaded);
  return usePendingQuestionsStore.subscribe((state, previous) => {
    if (state.items !== previous.items || state.loaded !== previous.loaded) {
      observe(state.items, state.loaded);
    }
  });
}
