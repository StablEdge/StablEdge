/**
 * 子代理标签页的输入框（方案 §2.3）：子代理可插话或可续聊时把只读输入框放开成一个精简输入框——
 * 只有正文和发送键（没有模式、模型、附件），Enter 直接发给子代理，不走主对话的发送门禁
 * （那些门禁看的是主对话的模型与流状态，和子代理无关）。
 */
import { useState, type ReactNode, type RefObject } from "react";
import { ArrowUp, Loader2 } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { useChatStore } from "../../stores/chatStore";
import { isSubmitEnter } from "../chat/composer/composerKeys";
import { sendToSubagent, subagentDialogMode, type SubagentDialogMode } from "./subagentDialog";

interface SubagentComposerOptions {
  threadId?: string | null;
  /** 调用方认定的子代理只读视图；为 false 时本 hook 什么都不做。 */
  viewOnly: boolean;
  editableRef: RefObject<HTMLDivElement | null>;
  rawText: string;
  syncFromDom: () => string;
}

export interface SubagentComposer {
  mode: SubagentDialogMode | null;
  placeholder?: string;
  actionBar?: ReactNode;
  /** 处理了这次按键（Enter 发送）时返回 true。 */
  handleKeyDown: (event: React.KeyboardEvent<HTMLDivElement>, blocked: boolean) => boolean;
}

export function useSubagentComposer({
  threadId,
  viewOnly,
  editableRef,
  rawText,
  syncFromDom,
}: SubagentComposerOptions): SubagentComposer {
  const { t } = useTranslation("chat");
  const meta = useChatStore((s) => (viewOnly && threadId ? s.subagentTabs[threadId] : undefined));
  const [sending, setSending] = useState(false);
  const mode = viewOnly ? subagentDialogMode(meta) : null;
  const errorCode = viewOnly ? meta?.dialogError : undefined;

  const submit = async () => {
    const text = syncFromDom().trim();
    // 现取标签状态：渲染之后可能已有新帧改了 phase 或换了 worker。
    const latest = threadId ? useChatStore.getState().subagentTabs[threadId] : undefined;
    if (!latest || !subagentDialogMode(latest) || !text || sending) return;
    setSending(true);
    const ok = await sendToSubagent(latest, text, useChatStore.setState).finally(() =>
      setSending(false),
    );
    const el = editableRef.current;
    if (ok && el) {
      el.innerHTML = "";
      syncFromDom();
    }
  };

  if (!viewOnly || (!mode && !errorCode)) {
    return { mode: null, handleKeyDown: () => false };
  }
  const hint = errorCode
    ? t(`composer.subagentDialog.error.${errorCode}`, {
        defaultValue: t("composer.subagentDialog.error.unknown"),
      })
    : t(
        mode === "steer"
          ? "composer.subagentDialog.steerHint"
          : "composer.subagentDialog.messageHint",
      );
  const actionBar = (
    <div className="flex items-center gap-2 px-1 py-1">
      <div
        className={`min-w-0 flex-1 truncate text-micro select-none ${errorCode ? "text-danger" : "text-fg-subtle"}`}
      >
        {mode || errorCode ? hint : t("composer.subagentReadOnlyHint")}
      </div>
      {mode && (
        <button
          type="button"
          data-testid="subagent-dialog-send"
          onClick={() => void submit()}
          disabled={!rawText.trim() || sending}
          className="flex h-8 items-center rounded-full bg-brand-600 px-2 text-on-accent transition-all hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50"
          title={t("composer.subagentDialog.send")}
          aria-label={t("composer.subagentDialog.send")}
        >
          {sending ? (
            <Loader2 size={16} className="animate-spin" />
          ) : (
            <ArrowUp size={16} strokeWidth={2.5} />
          )}
        </button>
      )}
    </div>
  );
  return {
    mode,
    placeholder: mode
      ? t(
          mode === "steer"
            ? "composer.placeholder.subagentSteer"
            : "composer.placeholder.subagentMessage",
        )
      : undefined,
    actionBar,
    handleKeyDown: (event, blocked) => {
      if (!mode || blocked || !isSubmitEnter(event)) return false;
      event.preventDefault();
      void submit();
      return true;
    },
  };
}
