/**
 * 排队消息的编辑态：与主输入框同一个编辑区组件（chip、粘贴、拖入、拖动换位、输入法都一致），
 * 而不是裸 textarea——后者会把附件 / 引用 chip 退化成看不懂的 marker 文本。
 */
import { useCallback, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { LOCAL_FILE_DROPZONE_ATTR } from "../../../platform/localFileDrag";
import {
  hydrateEditable,
  serializeEditable,
  SKILL_TOKEN_PREFIX,
} from "../../../components/Chat/chatInput";
import { splitLeadingQuoteBlock, wrapQuoteMarker } from "../../../components/Chat/messageText";
import { useChatAttachments } from "../../../components/Chat/useChatAttachments";
import { useEditableTextContextMenu } from "../../../components/Chat/EditableTextContextMenu";
import { useQueuedMessageStore, type QueuedMessage } from "../../../stores/queuedMessageStore";
import { ComposerEditable } from "../composer/ComposerEditable";
import { isComposingKey, isSubmitEnter, swallowImeConfirmEnter } from "../composer/composerKeys";
import {
  COMPOSER_FRAME_BASE_CLASS,
  COMPOSER_FRAME_COMPACT_PADDING_CLASS,
  COMPOSER_FRAME_DRAG_CLASS,
  COMPOSER_FRAME_IDLE_CLASS,
  COMPOSER_FRAME_TRANSITION_CLASS,
} from "../composer/composerClasses";
import { CHAT_BUTTON_GHOST_CLASS, CHAT_BUTTON_PRIMARY_CLASS } from "../surface/chatSurfaceStyles";
import { hasPendingImage, readComposerPayload } from "../composer/composerPayload";
import { capabilityKey } from "../capability-mention/ref/capabilityRef";
import { packHintKey } from "../power-pack/ref/packRef";

/** 正文里的 `#skill`（chip 存储格式）/ `@user` 恢复编辑时是纯文本：原来带着、正文里也还在的保留下来。 */
function keepMentioned(names: string[] | undefined, prefix: string, text: string): string[] {
  return (names ?? []).filter((name) => text.includes(`${prefix}${name}`));
}

function union(a: string[] | undefined, b: string[]): string[] | undefined {
  const merged = Array.from(new Set([...(a ?? []), ...b]));
  return merged.length > 0 ? merged : undefined;
}

export function QueuedEditor({
  threadId,
  item,
  onDone,
}: {
  threadId: string;
  item: QueuedMessage;
  onDone: () => void;
}) {
  const { t } = useTranslation("chat");
  const updateOptions = useQueuedMessageStore((state) => state.updateOptions);
  const remove = useQueuedMessageStore((state) => state.remove);
  const frameRef = useRef<HTMLDivElement>(null);
  const editableRef = useRef<HTMLDivElement>(null);
  const composingRef = useRef(false);
  const sync = useCallback(
    () => (editableRef.current ? serializeEditable(editableRef.current) : ""),
    [],
  );
  const attachments = useChatAttachments({
    threadId,
    editableRef,
    syncFromDom: sync,
    dropScopeRef: frameRef,
  });
  // 与主输入框同一个右键菜单：粘贴走同一个处理函数，图片 / 文件 / chip 与 Ctrl+V 一致。
  const editableMenu = useEditableTextContextMenu({
    editableRef,
    onMutate: sync,
    onPaste: attachments.handlePaste,
  });
  // 引用块是包在正文前的标记，只让用户改正文，保存时原样套回去。
  const { quote, rest } = splitLeadingQuoteBlock(item.options.content);

  useLayoutEffect(() => {
    const el = editableRef.current;
    if (!el) return;
    // 入队时记下的技能 / 提及名 / 能力引用：原文里对应的 token / marker 据此还原成 chip。
    // 能力引用保存时只认编辑区里仍在的 chip（readComposerPayload），不并入旧值。
    attachments.setAttachedFiles(
      hydrateEditable(el, rest, {
        skills: item.options.explicitSkills,
        mentions: item.options.mentionUsers,
        capabilities: [
          ...(item.options.explicitCapabilities?.map(capabilityKey) ?? []),
          ...(item.options.explicitPacks?.map(packHintKey) ?? []),
        ],
        pluginChips: item.options.pluginChips,
      }),
    );
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    // 只在进入编辑时灌一次内容。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = () => {
    const el = editableRef.current;
    if (!el || attachments.isCopyingFiles || hasPendingImage(el)) return;
    const payload = readComposerPayload(el);
    const content = `${wrapQuoteMarker(quote)}${payload.text}`.trim();
    if (!payload.text) remove(threadId, item.id);
    else {
      const { text: _text, ...fields } = payload;
      updateOptions(threadId, item.id, {
        ...fields,
        content,
        explicitSkills: union(
          payload.explicitSkills,
          keepMentioned(item.options.explicitSkills, SKILL_TOKEN_PREFIX, payload.text),
        ),
        mentionUsers: union(
          payload.mentionUsers,
          keepMentioned(item.options.mentionUsers, "@", payload.text),
        ),
      });
    }
    onDone();
  };

  return (
    <div
      ref={frameRef}
      {...{ [LOCAL_FILE_DROPZONE_ATTR]: "", "data-fs-dropzone": "" }}
      className={`${COMPOSER_FRAME_BASE_CLASS} ${COMPOSER_FRAME_TRANSITION_CLASS} ${COMPOSER_FRAME_COMPACT_PADDING_CLASS} ${
        attachments.isDragOver ? COMPOSER_FRAME_DRAG_CLASS : COMPOSER_FRAME_IDLE_CLASS
      }`}
      data-testid="queued-editor"
    >
      <ComposerEditable
        editableRef={editableRef}
        composingRef={composingRef}
        ariaLabel={t("queue.edit")}
        onMutate={sync}
        onRemoveFile={(id) => attachments.setAttachedFiles((p) => p.filter((f) => f.id !== id))}
        onPaste={attachments.handlePaste}
        onContextMenu={editableMenu.onContextMenu}
        onKeyDown={(event) => {
          if (isComposingKey(event, composingRef)) {
            swallowImeConfirmEnter(event, composingRef);
            return;
          }
          if (isSubmitEnter(event, composingRef)) {
            event.preventDefault();
            save();
          } else if (event.key === "Escape") {
            event.preventDefault();
            onDone();
          }
        }}
        className="max-h-[min(12rem,30vh)] min-h-[1.6em]"
      />
      {editableMenu.menuElement}
      <div className="mt-2 flex items-center gap-2">
        <span className="flex-1 truncate text-micro text-fg-subtle">{t("queue.editHint")}</span>
        <button type="button" onClick={onDone} className={CHAT_BUTTON_GHOST_CLASS}>
          {t("queue.cancel")}
        </button>
        <button
          type="button"
          onClick={save}
          disabled={attachments.isCopyingFiles}
          className={CHAT_BUTTON_PRIMARY_CLASS}
        >
          {t("queue.save")}
        </button>
      </div>
    </div>
  );
}
