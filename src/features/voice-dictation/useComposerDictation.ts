import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { isSubmitEnter, type ComposingRef } from "../chat/composer/composerKeys";
import {
  PREF_KEY_VOICE_DICTATION,
  PREF_KEY_VOICE_PAUSE_MS,
  VOICE_DICTATION_PREF_OFF,
  VOICE_PAUSE_DEFAULT_MS,
  VOICE_PAUSE_MAX_MS,
  VOICE_PAUSE_MIN_MS,
  VOICE_PAUSE_STEP_MS,
} from "./constants";
import { isDictationActive } from "./dictationState";
import { insertDictationText } from "./insertDictationText";
import { useVoiceDictation, type VoiceDictationController } from "./useVoiceDictation";
import { useVoiceCapability } from "./voiceCapabilityStore";

const ESCAPE_KEY = "Escape";

/** 设置里的听写开关（默认开）。 */
export function useDictationPref(): boolean {
  return useUiPreferences((s) => s.values[PREF_KEY_VOICE_DICTATION]) !== VOICE_DICTATION_PREF_OFF;
}

/** 偏好里存的断句停顿 → 毫秒；没设或不合法时用默认值，超出范围就截断。 */
export function parsePauseMs(raw: string | undefined): number {
  const value = Number(raw);
  if (!raw || !Number.isFinite(value)) return VOICE_PAUSE_DEFAULT_MS;
  return Math.min(VOICE_PAUSE_MAX_MS, Math.max(VOICE_PAUSE_MIN_MS, value));
}

/** 断句停顿的档位（毫秒，字符串存进偏好）。 */
export function pauseOptionValues(): string[] {
  const values: string[] = [];
  for (let ms = VOICE_PAUSE_MIN_MS; ms <= VOICE_PAUSE_MAX_MS; ms += VOICE_PAUSE_STEP_MS) {
    values.push(String(ms));
  }
  return values;
}

/** 设置里的断句停顿（毫秒）。 */
export function useDictationPauseMs(): number {
  return parsePauseMs(useUiPreferences((s) => s.values[PREF_KEY_VOICE_PAUSE_MS]));
}

/** 输入框自己的接线：听写要在这些入口前面插一手。 */
export interface ComposerDictationWiring {
  threadId?: string | null;
  composingRef: ComposingRef;
  handleSend: () => void;
  handleKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  handleInput: () => void;
}

export interface ComposerDictation {
  dictation: VoiceDictationController;
  available: boolean;
  /** 发送按钮：听写还在进行时先结束听写，等剩下的段补进来再发。 */
  send: () => void;
  /** 输入框打字：照常处理，并告诉宿主「有动静」。 */
  onInput: () => void;
  /** 听写进行中接管 Esc（取消）与发送回车（等转完再发）；返回 true 表示已处理。 */
  handleKey: (e: React.KeyboardEvent<HTMLDivElement>, menuOpen: boolean) => boolean;
}

/**
 * 主输入框的连续听写接线：设置开着且服务端声明可用时才显示麦克风；每段结果插在当前光标处后
 * 同步草稿。正在进行的会话不因能力变化中断（只影响下一次能不能开始）；切换会话时取消。
 */
export function useComposerDictation({
  enabled,
  editableRef,
  syncFromDom,
  composer,
}: {
  enabled: boolean;
  editableRef: RefObject<HTMLDivElement | null>;
  syncFromDom: () => string;
  composer: ComposerDictationWiring;
}): ComposerDictation {
  const prefOn = useDictationPref();
  const pauseMs = useDictationPauseMs();
  const wanted = enabled && prefOn;
  const available = useVoiceCapability((s) => s.capability?.available === true);
  const load = useVoiceCapability((s) => s.load);
  const latest = useRef(composer);
  useLayoutEffect(() => {
    latest.current = composer;
  });

  useEffect(() => {
    if (wanted) void load();
  }, [wanted, load]);

  const onText = useCallback(
    (text: string) => {
      const editable = editableRef.current;
      if (!editable) return;
      if (insertDictationText(editable, text)) syncFromDom();
    },
    [editableRef, syncFromDom],
  );

  const dictation = useVoiceDictation({ enabled: wanted, onText, pauseMs });
  const { cancel, finishThen, noteActivity } = dictation;
  const active = isDictationActive(dictation.state);

  // 切换会话等同点 ×：没转完的段丢掉，已经填进去的字留在原来的草稿里。
  const threadId = composer.threadId ?? null;
  const threadRef = useRef(threadId);
  useEffect(() => {
    if (threadRef.current === threadId) return;
    threadRef.current = threadId;
    void cancel();
  }, [threadId, cancel]);

  const send = useCallback(() => finishThen(() => latest.current.handleSend()), [finishThen]);

  const onInput = useCallback(() => {
    noteActivity();
    latest.current.handleInput();
  }, [noteActivity]);

  const handleKey = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>, menuOpen: boolean) => {
      if (!active || menuOpen) return false;
      if (e.key === ESCAPE_KEY) {
        e.preventDefault();
        void cancel();
        return true;
      }
      if (!isSubmitEnter(e, latest.current.composingRef)) return false;
      e.preventDefault();
      // 转完后按原来的按键再走一遍发送（保留 Ctrl/⌘+Enter 插话的语义）。
      finishThen(() => latest.current.handleKeyDown(e));
      return true;
    },
    [active, cancel, finishThen],
  );

  return {
    dictation,
    available: wanted && (available || active),
    send,
    onInput,
    handleKey,
  };
}
