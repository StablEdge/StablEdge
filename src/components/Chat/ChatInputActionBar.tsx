import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { ICON_SLOT, SlotIcon } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { ChatInputActionTools } from "./ChatInputActionTools";
import {
  COMPOSER_ACTION_BAR_CLASS,
  COMPOSER_ACTION_BAR_START_CLASS,
  COMPOSER_CHIP_CLASS,
  COMPOSER_CHIP_OFF_CLASS,
  COMPOSER_SEND_BUTTON_CLASS,
  COMPOSER_SEND_BUTTON_IDLE_PADDING_CLASS,
} from "../../features/chat/composer/composerClasses";
import type {
  FocusComposerAction,
  FocusComposerHistory,
} from "../../features/focus/useFocusComposer";

/** 对话模式与用量环在输入框顶栏（`ChatInputHeaderBar`），不在这里。 */
interface ChatInputActionBarProps {
  variant: "general" | "builder";
  threadId?: string | null;
  enableThinking: boolean;
  setEnableThinking: (enabled: boolean) => void;
  isStreaming?: boolean;
  canSend: boolean;
  sendDisabledReason?: string;
  canUseAgent?: boolean;
  isCopyingFiles?: boolean;
  onFilePick: () => void | Promise<void>;
  /** 给了就让附件按钮先弹出「文件 / 文件夹」再打开对应的系统选择窗。 */
  onFolderPick?: () => void | Promise<void>;
  onSend: () => void;
  onStop?: () => void;
  /** 默认运行中输入框有内容时把停止按钮换成「排队发送」（主输入框的 onSend 运行中走排队）。
   *  气泡内编辑的 onSend 没有排队语义，传 true 保持运行中只显示停止。 */
  stopOnlyWhileStreaming?: boolean;
  /** 专注档还没开始时，发送按钮向左展开成「开始专注」。 */
  focusAction?: FocusComposerAction | null;
  /** 专注档还没开始时，发送按钮左边的「历史提示词」。 */
  focusHistory?: FocusComposerHistory | null;
  /** 听写麦克风（发送键左边）；不可用时不传。 */
  voiceControl?: ReactNode;
  /** 截图按钮（「思考」右边）；只有主输入框在 Windows 上传。参数是工具条是否处于紧凑模式。 */
  screenshotControl?: (compact: boolean) => ReactNode;
  /** Builder：受控模型选择器等左侧扩展。 */
  leadingExtras?: ReactNode;
  /** Builder：Shell 策略等右侧发送前扩展。 */
  trailingExtras?: ReactNode;
  /**
   * 一行模式（P-039 第二步）：工具组已搬到框外上沿，这里只留右侧的发送一组，
   * 并且不再单独占一行（和编辑区同排，由 ChatComposerFrame 的 inlineActionBar 排版）。
   */
  hideTools?: boolean;
}

const COMPACT_ACTION_BAR_WIDTH_PX = 520;

/** memo：模型选择器较重，输入框每次按键时 props 不变就不必跟着重渲染。 */
export const ChatInputActionBar = memo(function ChatInputActionBar({
  variant,
  threadId,
  enableThinking,
  setEnableThinking,
  isStreaming = false,
  canSend,
  sendDisabledReason,
  isCopyingFiles = false,
  onFilePick,
  onFolderPick,
  onSend,
  onStop,
  stopOnlyWhileStreaming = false,
  focusAction = null,
  focusHistory = null,
  voiceControl,
  screenshotControl,
  leadingExtras,
  trailingExtras,
  hideTools = false,
}: ChatInputActionBarProps) {
  const { t } = useTranslation("chat");
  const rootRef = useRef<HTMLDivElement>(null);
  const [compactActions, setCompactActions] = useState(false);
  // 运行中输入框有内容时，发送按钮顺位换掉停止按钮：onSend 在运行中本就走排队（useComposerSubmit）。
  const queueing = isStreaming && !stopOnlyWhileStreaming && canSend;
  const showStop = isStreaming && !queueing;
  const sendFocus = queueing ? null : focusAction;
  const sendLabel = queueing ? t("input.queueSend") : t("input.send");
  const sendTitle = sendFocus
    ? sendFocus.title
    : isCopyingFiles
      ? t("input.copyingAttachments")
      : !canSend && sendDisabledReason
        ? sendDisabledReason
        : sendLabel;
  const sendAria = isCopyingFiles
    ? t("input.copyingAttachmentsAria")
    : !canSend && sendDisabledReason
      ? sendDisabledReason
      : sendLabel;

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const update = () => {
      const next = el.getBoundingClientRect().width < COMPACT_ACTION_BAR_WIDTH_PX;
      setCompactActions((current) => (current === next ? current : next));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [hideTools]);

  return (
    <div
      ref={rootRef}
      className={hideTools ? "flex shrink-0 select-none items-center" : COMPOSER_ACTION_BAR_CLASS}
    >
      {!hideTools && (
        <div className={COMPOSER_ACTION_BAR_START_CLASS}>
          <ChatInputActionTools
            variant={variant}
            threadId={threadId}
            enableThinking={enableThinking}
            setEnableThinking={setEnableThinking}
            onFilePick={onFilePick}
            onFolderPick={onFolderPick}
            screenshotControl={screenshotControl}
            leadingExtras={leadingExtras}
            compact={compactActions}
          />
        </div>
      )}

      <div className="flex shrink-0 items-center gap-1.5">
        {trailingExtras}
        {focusHistory && !isStreaming && (
          <button
            type="button"
            onClick={focusHistory.onClick}
            disabled={focusHistory.disabled}
            className={`${COMPOSER_CHIP_CLASS} px-2 ${COMPOSER_CHIP_OFF_CLASS}`}
            title={focusHistory.title}
            aria-label={t("focus.composer.history")}
          >
            <SlotIcon slot={ICON_SLOT.COMPOSER_HISTORY} size={13} />
            {!compactActions && <span>{t("focus.composer.history")}</span>}
          </button>
        )}
        {voiceControl}
        {showStop ? (
          <button
            type="button"
            // 必须隔断事件参数：调用方常把 store 的 `stopStreaming(threadId?)`
            // 直接传进来，若让 React 把 MouseEvent 注入第一个参数，事件对象会被
            // 当成 threadId，导致取消请求从未发出（Stop 失效）。
            onClick={() => onStop?.()}
            // 实色红底白图标：暗色下 --danger 是亮红、--on-danger 是近黑，方块会发黑；
            // 用角标那套两主题同值的实色（见 index.css --badge-danger / --on-badge）。
            className="p-2 rounded-full bg-badge-danger text-on-badge hover:opacity-90 transition-all"
            title={t("input.stopGenerating")}
            aria-label={t("input.stop")}
          >
            <SlotIcon slot={ICON_SLOT.COMPOSER_STOP} size={14} fill="currentColor" />
          </button>
        ) : (
          <button
            type="button"
            onClick={sendFocus ? sendFocus.onClick : onSend}
            disabled={sendFocus ? sendFocus.disabled : !canSend || isCopyingFiles}
            className={`${COMPOSER_SEND_BUTTON_CLASS} ${
              sendFocus ? "px-3" : COMPOSER_SEND_BUTTON_IDLE_PADDING_CLASS
            }`}
            title={sendTitle}
            aria-label={sendFocus ? sendFocus.label : sendAria}
          >
            {isCopyingFiles || sendFocus?.busy ? (
              <SlotIcon
                slot={ICON_SLOT.STATUS_RUNNING}
                size={16}
                className="shrink-0 animate-spin"
              />
            ) : sendFocus ? (
              <SlotIcon slot={ICON_SLOT.COMPOSER_SEND_FOCUS} size={15} className="shrink-0" />
            ) : (
              <SlotIcon
                slot={ICON_SLOT.COMPOSER_SEND}
                size={16}
                strokeWidth={2.5}
                className="shrink-0"
              />
            )}
            <span
              className={`overflow-hidden whitespace-nowrap text-caption font-medium transition-all duration-300 ease-out ${
                sendFocus ? "ml-1.5 max-w-24 opacity-100" : "ml-0 max-w-0 opacity-0"
              }`}
            >
              {sendFocus?.label ?? t("focus.bar.start")}
            </span>
          </button>
        )}
      </div>
    </div>
  );
});
