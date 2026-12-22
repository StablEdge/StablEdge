/**
 * 连续听写的纯状态机：宿主 `voice_input_event` → 界面状态。不碰 DOM、不发命令，便于单测。
 *
 * 流程：`starting`（已点麦克风，等宿主开麦）→ `recording`（`ready` 之后一直在听；每段切出后
 * 经 `transcribing` 进入 `pending`，`final` 按段号顺序到达并产出一次 `insert`）→ `finishing`
 * （不再收音，等剩下的段）→ `ended` 回到 `idle`。`cancelled` 回到 `idle`，`error` 停在
 * `error` 等用户关掉。单段转写失败（`segment_failed`）只记下错误码，听写继续。
 */
import type { VoiceInputEvent } from "../../generated/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { VOICE_END_CODE, VOICE_TRANSCRIBING_CODE } from "../../platform/voiceErrorCodes";
import { VOICE_LEVEL_HISTORY } from "./constants";

export type DictationPhase = "idle" | "starting" | "recording" | "finishing" | "error";
export type TranscribingStage =
  (typeof VOICE_TRANSCRIBING_CODE)[keyof typeof VOICE_TRANSCRIBING_CODE];
export type DictationEndReason = (typeof VOICE_END_CODE)[keyof typeof VOICE_END_CODE];

export interface DictationCountdown {
  reason: DictationEndReason;
  remainingMs: number;
}

export interface DictationState {
  phase: DictationPhase;
  /** `voice_input_start` 返回或第一条事件带来的会话号；别的会话的事件一律忽略。 */
  sessionId: string | null;
  levels: number[];
  elapsedMs: number;
  /** 还没出结果的段：段号 → 阶段（刚切出、排队中为 null）。 */
  pending: Readonly<Record<number, TranscribingStage | null>>;
  /** 快到自动结束时的倒计时。 */
  countdown: DictationCountdown | null;
  /** 最近一段转写失败的错误码（听写继续；下一段出结果后清掉）。 */
  segmentErrorCode: string | null;
  errorCode: string | null;
  /** 宿主给的说明原文（只放进悬停提示，界面正文按错误码取文案）。 */
  errorDetail: string;
}

export const DICTATION_IDLE: DictationState = {
  phase: "idle",
  sessionId: null,
  levels: [],
  elapsedMs: 0,
  pending: {},
  countdown: null,
  segmentErrorCode: null,
  errorCode: null,
  errorDetail: "",
};

export interface DictationStep {
  state: DictationState;
  /** 需要填进输入框的转写文本（有字才有）。 */
  insert: string | null;
}

const STAGES = new Set<string>(Object.values(VOICE_TRANSCRIBING_CODE));
const END_REASONS = new Set<string>(Object.values(VOICE_END_CODE));
/** 有字母或数字才算有内容；只有标点、空白的结果静默跳过。 */
const MEANINGFUL = /[\p{L}\p{N}]/u;

function isStage(code: string | null | undefined): code is TranscribingStage {
  return typeof code === "string" && STAGES.has(code);
}

function endReason(code: string | null | undefined): DictationEndReason {
  return typeof code === "string" && END_REASONS.has(code)
    ? (code as DictationEndReason)
    : VOICE_END_CODE.IDLE;
}

/** 听写是否还在进行（含开麦中、收尾中）。 */
export function isDictationActive(state: DictationState): boolean {
  return state.phase !== "idle" && state.phase !== "error";
}

/** 还在转写的段数。 */
export function pendingCount(state: DictationState): number {
  return Object.keys(state.pending).length;
}

/** 这条事件是不是本会话的：没在听写就都不是；会话号已知时必须相同。 */
function belongs(state: DictationState, event: VoiceInputEvent): boolean {
  if (!isDictationActive(state)) return false;
  return state.sessionId === null || state.sessionId === event.sessionId;
}

function withoutSegment(
  pending: DictationState["pending"],
  segment: number | null,
): DictationState["pending"] {
  if (segment === null || !(segment in pending)) return pending;
  const next = { ...pending };
  delete next[segment];
  return next;
}

export function reduceDictationEvent(state: DictationState, event: VoiceInputEvent): DictationStep {
  if (!belongs(state, event)) return { state, insert: null };
  const base = { ...state, sessionId: event.sessionId };
  const segment = event.segment ?? null;
  switch (event.kind) {
    case "ready":
      return { state: { ...base, phase: "recording", levels: [], elapsedMs: 0 }, insert: null };
    case "level":
      return {
        state: {
          ...base,
          levels: [...state.levels, event.level].slice(-VOICE_LEVEL_HISTORY),
          elapsedMs: event.elapsedMs,
        },
        insert: null,
      };
    case "transcribing": {
      if (segment === null) return { state: base, insert: null };
      const stage = isStage(event.code) ? event.code : (state.pending[segment] ?? null);
      return { state: { ...base, pending: { ...state.pending, [segment]: stage } }, insert: null };
    }
    case "final": {
      const text = event.text.trim();
      return {
        state: { ...base, pending: withoutSegment(state.pending, segment), segmentErrorCode: null },
        insert: MEANINGFUL.test(text) ? text : null,
      };
    }
    case "segment_failed":
      return {
        state: {
          ...base,
          pending: withoutSegment(state.pending, segment),
          segmentErrorCode: event.code ?? ERROR_CODE.VOICE_INPUT_FAILED,
          errorDetail: event.text,
        },
        insert: null,
      };
    case "countdown": {
      const remainingMs = event.remainingMs ?? null;
      const countdown =
        remainingMs === null ? null : { reason: endReason(event.code), remainingMs };
      return { state: { ...base, countdown }, insert: null };
    }
    case "finishing":
      return { state: { ...base, phase: "finishing", countdown: null }, insert: null };
    case "ended":
    case "cancelled":
      return { state: DICTATION_IDLE, insert: null };
    case "error":
      return {
        state: failed(event.code ?? ERROR_CODE.VOICE_INPUT_FAILED, event.text),
        insert: null,
      };
    default:
      return { state, insert: null };
  }
}

export function failed(code: string, detail: string): DictationState {
  return { ...DICTATION_IDLE, phase: "error", errorCode: code, errorDetail: detail };
}

/** 错误码 → `chat` 命名空间下的文案键。 */
export function dictationErrorKey(code: string | null): string {
  switch (code) {
    case ERROR_CODE.VOICE_INPUT_NO_SPEECH:
      return "voiceInput.error.noSpeech";
    case ERROR_CODE.VOICE_INPUT_NO_AUDIO:
      return "voiceInput.error.noAudio";
    case ERROR_CODE.VOICE_INPUT_DEVICE_MISSING:
    case ERROR_CODE.VOICE_INPUT_DEVICE_CONFIG_FAILED:
    case ERROR_CODE.VOICE_INPUT_DEVICE_START_FAILED:
      return "voiceInput.error.microphone";
    case ERROR_CODE.VOICE_INPUT_PERMISSION_DENIED:
      return "voiceInput.error.permissionDenied";
    case ERROR_CODE.VOICE_ASR_UNAUTHORIZED:
      return "voiceInput.error.signedOut";
    case ERROR_CODE.VOICE_ASR_UNAVAILABLE:
    case ERROR_CODE.VOICE_ASR_DISABLED:
    case ERROR_CODE.VOICE_ASR_ENTERPRISE_IDENTITY_REQUIRED:
    case ERROR_CODE.VOICE_ASR_COMPANY_SCOPE_FAILED:
    case ERROR_CODE.VOICE_ASR_MODEL_NOT_FOUND:
      return "voiceInput.error.unavailable";
    case ERROR_CODE.VOICE_ASR_NETWORK_FAILED:
    case ERROR_CODE.VOICE_ASR_TIMEOUT:
      return "voiceInput.error.network";
    case ERROR_CODE.VOICE_ASR_QUEUE_FULL:
      return "voiceInput.error.busy";
    case ERROR_CODE.VOICE_ASR_AUDIO_TOO_LARGE:
      return "voiceInput.error.tooLong";
    default:
      return "voiceInput.error.failed";
  }
}
