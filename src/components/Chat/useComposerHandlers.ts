/**
 * 聊天输入区的交互处理 hook（从 `ChatView` 拆出，体量治理）。
 *
 * 封装三个原本内联在 `ChatView` 的处理器：
 * - `handleSend`：发送链路，见 `useComposerSubmit`；
 * - `handleKeyDown`：「/」能力菜单（转给菜单登记表）/ mention 菜单导航 + Enter 发送；
 * - `handleInput`：同步 DOM 文本并触发自动补全检测。
 *
 * chip 的 Backspace / Delete 整块删除已收到 `ComposerEditable`（`chipBoundaryKeys`），所有 chip
 * 与所有挂载处共用一套规则。
 */
import { useCallback } from "react";
import type React from "react";
import { useChatAutocomplete } from "./useChatAutocomplete";
import { isComposingKey, swallowImeConfirmEnter } from "../../features/chat/composer/composerKeys";
import { useComposerSubmit, type UseComposerSubmitParams } from "./useComposerSubmit";
import { dispatchCapabilityMenuKey } from "../../features/chat/capability-mention/composer/composerCapabilityRegistry";

type Autocomplete = ReturnType<typeof useChatAutocomplete>;

interface UseComposerHandlersParams extends UseComposerSubmitParams {
  syncFromDom: () => string;
  autocomplete: Autocomplete;
}

export function useComposerHandlers({
  syncFromDom,
  autocomplete,
  ...submitParams
}: UseComposerHandlersParams) {
  const { composingRef } = submitParams;
  const {
    showMentionMenu,
    filteredColleagues,
    mentionMenuIdx,
    setMentionMenuIdx,
    mentionMenuRef,
    setShowMentionMenu,
    insertMention,
  } = autocomplete;
  const { handleSend, handleSubmitKey } = useComposerSubmit(submitParams);

  const handleInput = useCallback(() => {
    syncFromDom();
    autocomplete.checkTriggers();
  }, [syncFromDom, autocomplete]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      // IME 组字中 / 确认候选的 Enter：不发送、不导航菜单；mac 上吞掉确认 Enter 防多插换行（§51）。
      if (isComposingKey(e, composingRef)) {
        swallowImeConfirmEnter(e, composingRef);
        return;
      }

      // 「/」能力菜单（技能 / 插件 / MCP / CLI）打开时，方向键 / Enter / Tab / Esc 交给菜单。
      if (dispatchCapabilityMenuKey(e)) return;

      if (showMentionMenu && filteredColleagues.length > 0) {
        const scrollTo = (nextIdx: number) => {
          requestAnimationFrame(() => {
            mentionMenuRef.current
              ?.querySelector(`[data-menu-idx="${nextIdx}"]`)
              ?.scrollIntoView({ block: "nearest" });
          });
        };
        if (e.key === "ArrowDown") {
          e.preventDefault();
          const n = Math.min(mentionMenuIdx + 1, filteredColleagues.length - 1);
          setMentionMenuIdx(n);
          scrollTo(n);
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          const n = Math.max(mentionMenuIdx - 1, 0);
          setMentionMenuIdx(n);
          scrollTo(n);
          return;
        }
        if (e.key === "Enter" || e.key === "Tab") {
          e.preventDefault();
          insertMention(filteredColleagues[mentionMenuIdx]);
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setShowMentionMenu(false);
          return;
        }
      }

      handleSubmitKey(e);
    },
    [
      showMentionMenu,
      filteredColleagues,
      mentionMenuIdx,
      setMentionMenuIdx,
      mentionMenuRef,
      setShowMentionMenu,
      insertMention,
      handleSubmitKey,
      composingRef,
    ],
  );

  return { handleSend, handleInput, handleKeyDown };
}
