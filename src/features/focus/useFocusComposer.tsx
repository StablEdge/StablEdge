/**
 * 专注模式下输入框的另一种用法：没开始专注时，输入框里写的是这次专注的工作要求
 * （system prompt），发送按钮变成「开始专注」；开始时把文字存进专注设定并清空输入框，
 * 专注中输入框照常发消息。
 *
 * 没开始专注时输入框里的字随时存成本对话的草稿（重启应用也在）。切出专注档时清空输入框，
 * 切回来、换到别的对话、或结束专注时放回草稿；草稿是空的就放上次开始专注用的要求。
 * 选用历史版本会改草稿，这里跟着把输入框换掉。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { UI_MODE_FOCUS } from "../../entities/chat/modeTiers";
import { isLinuxHost } from "../../platform/hostPlatform";
import type { UiChatMode } from "../../stores/chatStore";
import { serializeEditable } from "../../components/Chat/chatInput";
import { FocusStartModal } from "./components/FocusStartModal";
import { FocusVersionModal } from "./components/FocusVersionModal";
import { useTerminalStore } from "../../stores/terminalStore";
import { isLiveTerminal } from "./focusTerminals";
import { remoteBlocker } from "./focusRemote";
import {
  DRAFT_FOCUS_KEY,
  FOCUS_SYSTEM_PROMPT_MAX_CHARS,
  focusConfig,
  useFocusStore,
} from "./focusStore";

function restoredPrompt(threadKey: string): string {
  const config = focusConfig(useFocusStore.getState(), threadKey);
  return config.draftPrompt || config.systemPrompt;
}

export interface FocusComposerAction {
  label: string;
  disabled: boolean;
  title: string;
  busy: boolean;
  onClick: () => void;
}

export interface FocusComposerHistory {
  disabled: boolean;
  title: string;
  onClick: () => void;
}

export interface FocusComposerHandle {
  /** 非空时：发送按钮左边放「历史提示词」，打开工作要求的历史版本。 */
  history: FocusComposerHistory | null;
  /** 非空时：发送按钮换成这个动作，回车也走它。 */
  action: FocusComposerAction | null;
  placeholder: string | null;
  modal: ReactNode;
}

export function useFocusComposer({
  enabled,
  threadId,
  chatMode,
  editableRef,
  rawText,
  syncFromDom,
}: {
  enabled: boolean;
  threadId?: string | null;
  chatMode: UiChatMode;
  editableRef: React.RefObject<HTMLDivElement | null>;
  rawText: string;
  syncFromDom: () => string;
}): FocusComposerHandle {
  const { t } = useTranslation("chat");
  const threadKey = threadId ?? DRAFT_FOCUS_KEY;
  const {
    hydrated,
    active,
    starting,
    targets,
    terminals,
    fileCount,
    remoteBlock,
    draftPrompt,
    hasVersions,
    candidates,
    candidatesLoaded,
    setSystemPrompt,
    setDraftPrompt,
    start,
  } = useFocusStore(
    useShallow((s) => ({
      hydrated: s.hydrated,
      active: Boolean(s.sessionByThread[threadKey]),
      starting: s.startingThreads.includes(threadKey),
      targets: s.configByThread[threadKey]?.targets ?? null,
      terminals: s.configByThread[threadKey]?.terminals ?? null,
      fileCount: s.configByThread[threadKey]?.files?.length ?? 0,
      remoteBlock: remoteBlocker(s.configByThread[threadKey]?.remote),
      draftPrompt: s.configByThread[threadKey]?.draftPrompt ?? "",
      hasVersions: s.versions.length > 0,
      candidates: s.candidates,
      candidatesLoaded: s.candidatesLoaded,
      setSystemPrompt: s.setSystemPrompt,
      setDraftPrompt: s.setDraftPrompt,
      start: s.start,
    })),
  );
  const liveShells = useTerminalStore(
    useShallow((s) => s.sessions.filter(isLiveTerminal).map((info) => info.shell_id)),
  );
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const focusMode = enabled && chatMode === UI_MODE_FOCUS;
  const idle = focusMode && !active;
  /** 输入框里现在是哪个对话的草稿；`null` = 不是草稿（不在专注档、专注中或还没读进设定）。 */
  const ownerRef = useRef<string | null>(null);
  // 打字时直接用 rawText（syncFromDom 刚序列化好的），不再每个键重新序列化整个输入框。
  // 档位 / 对话切换的那一轮 rawText 可能还是 fillInput 之前的旧值，那时才读 DOM。
  const rawTextRef = useRef(rawText);
  rawTextRef.current = rawText;
  const lastDraftSyncRef = useRef({ rawText, key: "" });

  const fillInput = useCallback(
    (text: string) => {
      const el = editableRef.current;
      if (!el) return;
      el.textContent = text;
      syncFromDom();
    },
    [editableRef, syncFromDom],
  );

  // 进入「没开始专注」时接管输入框：框是空的、或刚换了对话，就放回该对话的草稿。
  useEffect(() => {
    const el = editableRef.current;
    if (!idle || !hydrated || !el) {
      ownerRef.current = null;
      return;
    }
    const switched = ownerRef.current !== null && ownerRef.current !== threadKey;
    ownerRef.current = threadKey;
    const empty = !rawTextRef.current.trim() && !serializeEditable(el).trim();
    if (switched || empty) fillInput(restoredPrompt(threadKey));
  }, [idle, hydrated, threadKey, editableRef, fillInput]);

  // 输入框里的字随时存成草稿。
  useEffect(() => {
    const el = editableRef.current;
    const key = `${idle}|${hydrated}|${threadKey}`;
    const last = lastDraftSyncRef.current;
    const typed = last.key === key && last.rawText !== rawText;
    lastDraftSyncRef.current = { rawText, key };
    if (!el || ownerRef.current !== threadKey) return;
    setDraftPrompt(threadKey, typed ? rawText : serializeEditable(el));
  }, [rawText, idle, hydrated, threadKey, editableRef, setDraftPrompt]);

  // 草稿被别处改了（选用历史版本），输入框跟着换。
  useEffect(() => {
    const el = editableRef.current;
    if (!el || ownerRef.current !== threadKey) return;
    const latest = focusConfig(useFocusStore.getState(), threadKey).draftPrompt ?? "";
    if (rawTextRef.current !== latest && serializeEditable(el) !== latest) fillInput(latest);
  }, [draftPrompt, threadKey, editableRef, fillInput]);

  // 离开专注档时收走输入框里的工作要求（草稿已经存着），别把它当普通消息留在框里。
  const wasFocusMode = useRef(focusMode);
  useEffect(() => {
    const left = wasFocusMode.current && !focusMode;
    wasFocusMode.current = focusMode;
    if (left && !active && hydrated) fillInput("");
  }, [focusMode, active, hydrated, fillInput]);

  const confirmStart = async (solidWallpaper: boolean) => {
    setConfirmOpen(false);
    const el = editableRef.current;
    const text = el ? serializeEditable(el).trim() : "";
    setSystemPrompt(threadKey, text);
    fillInput("");
    await start(threadKey, solidWallpaper);
    const after = editableRef.current;
    const failed = !useFocusStore.getState().sessionByThread[threadKey];
    if (failed && after && !serializeEditable(after).trim()) fillInput(text);
  };

  if (!idle) return { history: null, action: null, placeholder: null, modal: null };

  const promptLength = rawText.trim().length;
  const picked = targets ?? [];
  const pickedTerminals = terminals ?? [];
  const missing =
    (candidatesLoaded && picked.some((c) => !candidates.some((x) => x.key === c.key))) ||
    pickedTerminals.some((target) => !liveShells.includes(target.shellId));
  const reason =
    picked.length === 0 && pickedTerminals.length === 0 && fileCount === 0
      ? t("focus.composer.needTargets")
      : missing
        ? t("focus.bar.targetMissing")
        : promptLength > FOCUS_SYSTEM_PROMPT_MAX_CHARS
          ? t("focus.composer.tooLong", { count: promptLength, max: FOCUS_SYSTEM_PROMPT_MAX_CHARS })
          : remoteBlock
            ? t(remoteBlock === "peer" ? "focus.remote.needPeer" : "focus.remote.needSenders")
            : null;

  return {
    history: {
      disabled: !hasVersions,
      title: hasVersions ? t("focus.composer.history") : t("focus.history.emptyHint"),
      onClick: () => setHistoryOpen(true),
    },
    action: {
      label: t("focus.bar.start"),
      disabled: reason !== null || starting,
      title: reason ?? t("focus.bar.start"),
      busy: starting,
      onClick: () => {
        if (reason !== null || starting) return;
        // 确认框只讲「专注期间换成纯色壁纸」这一件事。Linux 上宿主换不了壁纸（只有 Windows
        // 实现），没有可选的，所以不弹、直接开始，也不要求换壁纸。
        if (isLinuxHost()) void confirmStart(false);
        else setConfirmOpen(true);
      },
    },
    placeholder: t("focus.composer.placeholder"),
    modal: confirmOpen ? (
      <FocusStartModal
        onCancel={() => setConfirmOpen(false)}
        onConfirm={(solid) => void confirmStart(solid)}
      />
    ) : historyOpen ? (
      <FocusVersionModal threadKey={threadKey} onClose={() => setHistoryOpen(false)} />
    ) : null,
  };
}
