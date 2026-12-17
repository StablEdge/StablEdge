import { useCallback, useEffect, useRef, useState } from "react";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { EVENT } from "../../platform/events";
import { CommandError, invokeCmd } from "../../platform/invoke";
import { listenHostEvent } from "../../platform/listen";
import { VOICE_ACTIVITY_THROTTLE_MS, VOICE_PAUSE_DEFAULT_MS } from "./constants";
import {
  DICTATION_IDLE,
  failed,
  isDictationActive,
  reduceDictationEvent,
  type DictationState,
} from "./dictationState";

export interface VoiceDictationController {
  state: DictationState;
  /** 已按发送，等剩下的段补进输入框再发。 */
  sendPending: boolean;
  /** 开始连续听写（空闲或出错后可用）。 */
  start: () => Promise<void>;
  /** 结束听写：正在说的这段也转出来，等所有段转完再结束。 */
  stop: () => Promise<void>;
  /** 取消听写：没转完的段丢掉，已经填进输入框的字保留。 */
  cancel: () => Promise<void>;
  /** 用户在输入框打字：算有动静，重置宿主的空闲结束计时（自带节流）。 */
  noteActivity: () => void;
  /**
   * 听写没在进行就立刻执行 `action`；在进行就先结束听写，等所有段补进输入框（或出错）后再执行。
   * 取消听写会把它一起取消。用于「按回车 / 点发送时等没转完的那段补进来再发」。
   */
  finishThen: (action: () => void) => void;
  dismissError: () => void;
}

function errorOf(cause: unknown): DictationState {
  if (cause instanceof CommandError) return failed(cause.code, cause.message);
  return failed(
    ERROR_CODE.VOICE_INPUT_FAILED,
    cause instanceof Error ? cause.message : String(cause),
  );
}

/**
 * 输入框连续听写会话。`onText` 按段号顺序收到每段转写结果（已去首尾空白、有字才给），由调用方
 * 写进输入框。`enabled` 为 false 时不监听事件；卸载时若还有会话就取消，免得麦克风一直开着。
 */
export function useVoiceDictation({
  enabled,
  onText,
  pauseMs = VOICE_PAUSE_DEFAULT_MS,
}: {
  enabled: boolean;
  onText: (text: string) => void;
  /** 断句停顿（毫秒），宿主再按 1–5 秒截断。 */
  pauseMs?: number;
}): VoiceDictationController {
  const [state, setState] = useState<DictationState>(DICTATION_IDLE);
  const stateRef = useRef(state);
  const onTextRef = useRef(onText);
  const lastActivityRef = useRef(0);
  const afterRef = useRef<(() => void) | null>(null);
  const [sendPending, setSendPending] = useState(false);
  useEffect(() => {
    onTextRef.current = onText;
  }, [onText]);

  const update = useCallback((target: DictationState) => {
    const previous = stateRef.current.phase;
    const after = afterRef.current;
    // 按发送时一句没说：「没听到说话」不算错，直接回到空闲去发送。
    const next =
      after && target.errorCode === ERROR_CODE.VOICE_INPUT_NO_SPEECH ? DICTATION_IDLE : target;
    stateRef.current = next;
    setState(next);
    if (!after) return;
    if (!isDictationActive(next)) {
      afterRef.current = null;
      setSendPending(false);
      after();
    } else if (next.phase === "recording" && previous !== "recording") {
      // 按发送时还在开麦：一就绪就结束。
      void invokeCmd(CMD.VOICE_INPUT_STOP).catch(() => false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const unlisten = listenHostEvent(EVENT.HOST.VOICE_INPUT_EVENT, (event) => {
      const step = reduceDictationEvent(stateRef.current, event.payload);
      // 先填字再更新状态：结束时要发送的内容必须已经在输入框里。
      if (step.insert) onTextRef.current(step.insert);
      if (step.state !== stateRef.current) update(step.state);
    });
    return () => {
      void unlisten.then((dispose) => dispose());
    };
  }, [enabled, update]);

  useEffect(
    () => () => {
      if (isDictationActive(stateRef.current)) {
        void invokeCmd(CMD.VOICE_INPUT_CANCEL).catch(() => false);
      }
    },
    [],
  );

  const start = useCallback(async () => {
    if (!enabled || isDictationActive(stateRef.current)) return;
    update({ ...DICTATION_IDLE, phase: "starting" });
    try {
      const response = await invokeCmd(CMD.VOICE_INPUT_START, {
        request: { autoStopSilenceMs: pauseMs },
      });
      const current = stateRef.current;
      // 事件可能先于命令返回到达；会话仍在进行才记下会话号。
      if (isDictationActive(current)) {
        update({ ...current, sessionId: response.sessionId });
      }
    } catch (cause) {
      update(errorOf(cause));
    }
  }, [enabled, pauseMs, update]);

  const stop = useCallback(async () => {
    if (stateRef.current.phase !== "recording") return;
    try {
      await invokeCmd(CMD.VOICE_INPUT_STOP);
    } catch (cause) {
      update(errorOf(cause));
    }
  }, [update]);

  const cancel = useCallback(async () => {
    if (!isDictationActive(stateRef.current)) return;
    // 取消失败只可能是会话已经结束，界面照样回到空闲；宿主随后的事件也会被忽略。
    afterRef.current = null;
    setSendPending(false);
    update(DICTATION_IDLE);
    await invokeCmd(CMD.VOICE_INPUT_CANCEL).catch(() => false);
  }, [update]);

  const noteActivity = useCallback(() => {
    if (stateRef.current.phase !== "recording") return;
    const now = Date.now();
    if (now - lastActivityRef.current < VOICE_ACTIVITY_THROTTLE_MS) return;
    lastActivityRef.current = now;
    void invokeCmd(CMD.VOICE_INPUT_ACTIVITY).catch(() => false);
  }, []);

  const finishThen = useCallback(
    (action: () => void) => {
      if (!isDictationActive(stateRef.current)) {
        action();
        return;
      }
      afterRef.current = action;
      setSendPending(true);
      void stop();
    },
    [stop],
  );

  const dismissError = useCallback(() => update(DICTATION_IDLE), [update]);

  return { state, sendPending, start, stop, cancel, noteActivity, finishThen, dismissError };
}
