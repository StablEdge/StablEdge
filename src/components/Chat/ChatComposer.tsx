/**
 * P7-2 抽出：聊天主面板的底部输入区。
 *
 * 责任：
 * - 渲染 contentEditable 输入框、「/」能力菜单（技能 / 插件 / MCP / CLI，见
 *   `features/chat/capability-mention/menu/CapabilitySuggestMenu`）与 `@` 同事补全下拉、
 *   模式切换 + 模型选择 + 发送按钮；
 * - 把附件 / 自动补全 / 发送等动作通过 props 注入，本身不直连 store。
 *
 * 拆分原则与 hooks 一致：状态机交给 `useChatAttachments` / `useChatAutocomplete`
 * 维护，本组件仅消费它们的 handle，让 ChatView 顶层只剩组合。
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChatComposerFrame } from "./ChatComposerFrame";
import { ChatInputActionBar } from "./ChatInputActionBar";
import { ChatInputActionTools } from "./ChatInputActionTools";
import { ChatInputHeaderBar } from "./ChatInputHeaderBar";
import type { UiChatMode } from "../../stores/chatStore";
import type { AttachedFile } from "./chatInput";
import { insertSkillChipAtCaret } from "./chatInput/chipFactory";
import { COMPOSER_INPUT_MIN_HEIGHT_CLASS, placeCursorAfter } from "./chatInput";
import { ComposerEditable } from "../../features/chat/composer/ComposerEditable";
import { COMPOSER_DROP_OVERLAY_CLASS } from "../../features/chat/composer/composerClasses";
import { isComposingKey, isSubmitEnter } from "../../features/chat/composer/composerKeys";
import type { PasteEventLike } from "../../features/chat/composer/composerPaste";
import { PluginBindingChips } from "../../features/plugin-workspace/PluginBindingChips";
import { ThreadWorktreeBar } from "../../features/thread-worktree/ThreadWorktreeBar";
import { useSideAskSeed } from "../../features/side-ask/sideAsk";
import { useSideAskComposerReset } from "../../features/side-ask/useSideAskComposerReset";
import { FocusBarSlot } from "../../features/focus/components/FocusBarSlot";
import { FocusComposerBar } from "../../features/focus/components/FocusComposerBar";
import { useFocusComposer } from "../../features/focus/useFocusComposer";
import { UI_MODE_FOCUS } from "../../entities/chat/modeTiers";
import type { ChatAutocompleteHandle } from "./useChatAutocomplete";
import { CapabilitySuggestMenu } from "../../features/chat/capability-mention/menu/CapabilitySuggestMenu";
import { MentionSuggestMenu } from "./MentionSuggestMenu";
import { useEditableTextContextMenu } from "./EditableTextContextMenu";
import { useAnimatedHeight } from "./useAnimatedHeight";
import { useComposerPlaceholder } from "./useComposerPlaceholder";
import { useSubagentComposer } from "../../features/subagent-dialog/useSubagentComposer";
import { useComposerDictation } from "../../features/voice-dictation/useComposerDictation";
import { VoiceDictationButton } from "../../features/voice-dictation/VoiceDictationButton";
import { VoiceDictationStrip } from "../../features/voice-dictation/VoiceDictationStrip";
import { ComposerQuoteStrip } from "../../features/chat/composer/ComposerQuoteStrip";
import { ComposerResizeGrip } from "../../features/chat/composer/ComposerResizeGrip";
import { useComposerResize } from "../../features/chat/composer/useComposerResize";
import { useComposerScreenshot } from "../../features/chat/screenshot/useComposerScreenshot";

interface ChatComposerProps {
  variant: "general" | "builder";
  compact: boolean;
  readOnly?: boolean;
  threadId?: string | null;

  editableRef: React.RefObject<HTMLDivElement | null>;
  rawText: string;
  composingRef: React.MutableRefObject<boolean>;

  attachedFiles: AttachedFile[];
  setAttachedFiles: React.Dispatch<React.SetStateAction<AttachedFile[]>>;
  isCopyingFiles: boolean;
  isDragOver: boolean;

  // Drop / drag UI handlers (only the visual zone; Tauri 原生拖入由 hook 自身处理)。
  handleDragOver: (e: React.DragEvent) => void;
  handleDragLeave: (e: React.DragEvent) => void;
  handleDrop: (e: React.DragEvent) => void;

  // Composition / paste / DOM sync
  syncFromDom: () => string;
  handleInput: () => void;
  handleKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  handlePaste: (e: PasteEventLike) => void;

  // Autocomplete
  autocomplete: ChatAutocompleteHandle;

  // Bottom buttons
  isStreaming: boolean;
  hasContent: boolean;
  canSend?: boolean;
  sendDisabledReason?: string;
  canUseAgent?: boolean;
  chatMode: UiChatMode;
  setChatMode: (m: UiChatMode) => void;
  enableThinking: boolean;
  setEnableThinking: (enabled: boolean) => void;
  handleSend: () => void;
  stopStreaming: () => void;
  handleFilePick: () => Promise<void>;
  handleFolderPick?: () => Promise<void>;
  quotedText?: string;
  onClearQuote?: () => void;
  notice?: ReactNode;
  /** 紧贴输入框上沿、与外框接合的区域（预发送队列）。 */
  attachedTop?: ReactNode;
  leadingExtras?: ReactNode;
  trailingExtras?: ReactNode;
}

export function ChatComposer({
  variant,
  compact,
  threadId,
  editableRef,
  rawText,
  composingRef,
  attachedFiles,
  setAttachedFiles,
  isCopyingFiles,
  isDragOver,
  handleDragOver,
  handleDragLeave,
  handleDrop,
  syncFromDom,
  handleInput,
  handleKeyDown,
  handlePaste,
  autocomplete,
  isStreaming,
  hasContent,
  canSend = hasContent,
  sendDisabledReason,
  canUseAgent = true,
  chatMode,
  setChatMode,
  enableThinking,
  setEnableThinking,
  handleSend,
  stopStreaming,
  handleFilePick,
  handleFolderPick,
  quotedText = "",
  onClearQuote,
  notice,
  attachedTop,
  leadingExtras,
  trailingExtras,
  readOnly: viewOnly = false,
}: ChatComposerProps) {
  const { t } = useTranslation("chat");
  // 子代理标签：可插话 / 可续聊时放开成精简输入框（features/subagent-dialog）。
  const subagent = useSubagentComposer({ threadId, viewOnly, editableRef, rawText, syncFromDom });
  const readOnly = viewOnly && !subagent.mode;
  const editableFrameRef = useAnimatedHeight(editableRef);
  // P-039：拖顶边调高，档位记进偏好；最高一档就是原来的「放大输入框」，放大按钮已删。
  // 只有带上沿的主输入框有「一行」档：工具组搬到上沿，发送键和编辑区同排。
  const hasHeader = !viewOnly && variant === "general";
  const resize = useComposerResize(editableRef, !readOnly, hasHeader);
  const singleLine = hasHeader && resize.singleLine && !subagent.actionBar;
  const {
    showSkillMenu,
    filteredColleagues,
    mentionNotice,
    colleaguesTruncated,
    showMentionMenu,
    setShowMentionMenu,
    mentionMenuIdx,
    setMentionMenuIdx,
    mentionMenuRef,
    insertMention,
    checkTriggers,
  } = autocomplete;

  const focus = useFocusComposer({
    enabled: !viewOnly && variant === "general",
    threadId,
    chatMode,
    editableRef,
    rawText,
    syncFromDom,
  });
  // 「/」菜单没有匹配时也开着（显示空状态 / 去能力中心找找）。
  const skillMenuOpen = showSkillMenu;
  const menuOpen = skillMenuOpen || (showMentionMenu && filteredColleagues.length > 0);
  // 听写：结果插在光标处，发送仍由用户确认；按发送时等没转完的段补进来（features/voice-dictation）。
  const voice = useComposerDictation({
    enabled: !viewOnly && variant === "general",
    editableRef,
    syncFromDom,
    composer: { threadId, composingRef, handleSend, handleKeyDown, handleInput },
  });
  // 截图：结果落盘后放进本输入框，按设置自动发送（features/chat/screenshot）。
  const screenshotControl = useComposerScreenshot({
    enabled: !viewOnly && !subagent.mode && variant === "general",
    composer: { threadId, editableRef, syncFromDom, canSend, send: voice.send },
    attachments: { attachedFiles, setAttachedFiles, isCopyingFiles },
  });
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (subagent.handleKeyDown(e, isComposingKey(e, composingRef) || menuOpen)) return;
    if (focus.action && isSubmitEnter(e, composingRef) && !menuOpen) {
      e.preventDefault();
      focus.action.onClick();
      return;
    }
    if (!voice.handleKey(e, menuOpen)) handleKeyDown(e);
  };
  const placeholder = useComposerPlaceholder({
    subagentPlaceholder: subagent.placeholder,
    readOnly,
    variant,
    focusPlaceholder: focus.placeholder,
  });
  const editableMenu = useEditableTextContextMenu({
    editableRef,
    onMutate: syncFromDom,
    disabled: readOnly,
    onPaste: handlePaste,
  });
  // 工具组（附件、模型、思考、截图）平时在框内操作条；一行模式搬到上沿，宽度有限，思考、截图只留图标。
  const toolProps = { variant, threadId, enableThinking, setEnableThinking, screenshotControl };
  const pickProps = { onFilePick: handleFilePick, onFolderPick: handleFolderPick };
  const headerTools = singleLine ? (
    <ChatInputActionTools {...toolProps} {...pickProps} compact inHeader />
  ) : undefined;
  useSideAskSeed(threadId ?? null, editableRef, syncFromDom);
  useSideAskComposerReset(threadId ?? null, editableRef, rawText);

  return (
    <ChatComposerFrame
      compact={compact}
      isDragOver={!viewOnly && isDragOver}
      onDragOver={viewOnly ? undefined : handleDragOver}
      onDragLeave={viewOnly ? undefined : handleDragLeave}
      onDrop={viewOnly ? undefined : handleDrop}
      notice={notice}
      attachedTop={viewOnly ? undefined : attachedTop}
      inlineActionBar={singleLine}
      header={
        hasHeader ? (
          <>
            <ThreadWorktreeBar threadId={threadId} />
            <FocusBarSlot open={chatMode === UI_MODE_FOCUS}>
              <FocusComposerBar threadId={threadId} />
            </FocusBarSlot>
            <ChatInputHeaderBar
              threadId={threadId}
              chatMode={chatMode}
              setChatMode={setChatMode}
              showProject
              tools={headerTools}
              onPickSkill={(name) => {
                const el = editableRef.current;
                if (!el) return;
                el.focus();
                placeCursorAfter(insertSkillChipAtCaret(el, name));
                syncFromDom();
              }}
            />
          </>
        ) : undefined
      }
      actionBar={
        subagent.actionBar ? (
          subagent.actionBar
        ) : readOnly ? (
          <div className="px-1 py-1 text-micro text-fg-subtle select-none">
            {t("composer.subagentReadOnlyHint")}
          </div>
        ) : (
          <ChatInputActionBar
            {...toolProps}
            {...pickProps}
            isStreaming={isStreaming}
            canSend={canSend}
            sendDisabledReason={sendDisabledReason}
            canUseAgent={canUseAgent}
            isCopyingFiles={isCopyingFiles}
            onSend={voice.send}
            onStop={stopStreaming}
            focusAction={focus.action}
            focusHistory={focus.history}
            voiceControl={
              voice.available ? <VoiceDictationButton dictation={voice.dictation} /> : undefined
            }
            leadingExtras={leadingExtras}
            trailingExtras={trailingExtras}
            hideTools={singleLine}
          />
        )
      }
    >
      {!viewOnly && <PluginBindingChips threadId={threadId} />}
      {!viewOnly && quotedText && <ComposerQuoteStrip text={quotedText} onClear={onClearQuote} />}
      {!viewOnly && isDragOver && (
        <div className={COMPOSER_DROP_OVERLAY_CLASS}>
          <span className="text-body">{t("composer.dropHint")}</span>
        </div>
      )}
      {/*
        「/」能力菜单（技能 / 插件 / MCP / CLI）。直接挂在输入框外框下：锚点贴外框上沿，
        弹层与输入框等宽。键盘由 useComposerHandlers 经登记表转给它；它同时登记当前档位，
        输入框里的能力包裹与悬停卡据此判断 MCP / CLI 能不能用。
      */}
      <CapabilitySuggestMenu
        autocomplete={autocomplete}
        threadId={threadId}
        chatMode={chatMode}
        editableRef={editableRef}
        onMutate={syncFromDom}
        onSwitchToAgent={canUseAgent ? () => setChatMode("agent") : undefined}
      />
      {!readOnly && <ComposerResizeGrip resize={resize} />}
      {voice.available && <VoiceDictationStrip dictation={voice.dictation} />}
      <div className="flex items-start">
        <div className="relative grid grid-cols-1 flex-1 min-w-0">
          {!rawText.trim() && (
            <div className="col-start-1 row-start-1 text-subtitle text-fg-subtle pointer-events-none select-none">
              {placeholder}
            </div>
          )}

          <div
            ref={editableFrameRef}
            className={`col-start-1 row-start-1 -mr-2.5 self-start overflow-hidden ease-out reduce-motion:transition-none ${
              resize.drag ? "transition-none" : "transition-[height] duration-150"
            }`}
          >
            <ComposerEditable
              editableRef={editableRef}
              composingRef={composingRef}
              readOnly={readOnly}
              onMutate={syncFromDom}
              onRemoveFile={(id) => setAttachedFiles((p) => p.filter((f) => f.id !== id))}
              onInput={voice.onInput}
              onKeyDown={onKeyDown}
              onPaste={handlePaste}
              onContextMenu={editableMenu.onContextMenu}
              onCompositionEnd={() => {
                syncFromDom();
                checkTriggers();
              }}
              style={resize.editableStyle}
              className={`${COMPOSER_INPUT_MIN_HEIGHT_CLASS} pr-2.5 ${
                readOnly ? "pointer-events-none select-none opacity-70" : ""
              }`}
            />
          </div>
          {editableMenu.menuElement}

          <MentionSuggestMenu
            open={
              !skillMenuOpen &&
              showMentionMenu &&
              (filteredColleagues.length > 0 || mentionNotice !== null)
            }
            colleagues={filteredColleagues}
            notice={mentionNotice}
            truncated={colleaguesTruncated}
            activeIdx={mentionMenuIdx}
            panelRef={mentionMenuRef}
            onActiveIdxChange={setMentionMenuIdx}
            onPick={insertMention}
            onClose={() => setShowMentionMenu(false)}
          />
        </div>
      </div>
      {focus.modal}
    </ChatComposerFrame>
  );
}
