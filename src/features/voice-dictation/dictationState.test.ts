import { describe, expect, it } from "vitest";
import type { VoiceInputEvent } from "../../generated/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { VOICE_END_CODE, VOICE_TRANSCRIBING_CODE } from "../../platform/voiceErrorCodes";
import { VOICE_LEVEL_HISTORY } from "./constants";
import {
  DICTATION_IDLE,
  dictationErrorKey,
  isDictationActive,
  pendingCount,
  reduceDictationEvent,
  type DictationState,
} from "./dictationState";

const STARTING: DictationState = { ...DICTATION_IDLE, phase: "starting" };

function voiceEvent(
  kind: VoiceInputEvent["kind"],
  extra: Partial<VoiceInputEvent> = {},
): VoiceInputEvent {
  return {
    sessionId: "s1",
    kind,
    text: "",
    level: 0,
    elapsedMs: 0,
    code: null,
    segment: null,
    remainingMs: null,
    ...extra,
  };
}

function run(events: VoiceInputEvent[], from: DictationState = STARTING) {
  const inserted: string[] = [];
  let state = from;
  for (const item of events) {
    const step = reduceDictationEvent(state, item);
    state = step.state;
    if (step.insert) inserted.push(step.insert);
  }
  return { state, inserted };
}

describe("reduceDictationEvent", () => {
  it("keeps listening while segments are transcribed and inserts each result", () => {
    const { state, inserted } = run([
      voiceEvent("ready"),
      voiceEvent("level", { level: 0.4, elapsedMs: 50 }),
      voiceEvent("transcribing", { segment: 1 }),
      voiceEvent("transcribing", { segment: 1, code: VOICE_TRANSCRIBING_CODE.UPLOADING }),
      voiceEvent("transcribing", { segment: 2 }),
      voiceEvent("final", { segment: 1, text: " 第一段 " }),
    ]);
    expect(state.phase).toBe("recording");
    expect(state.sessionId).toBe("s1");
    expect(state.elapsedMs).toBe(50);
    expect(state.pending).toEqual({ 2: null });
    expect(pendingCount(state)).toBe(1);
    expect(inserted).toEqual(["第一段"]);
  });

  it("skips empty and punctuation-only results silently", () => {
    const { state, inserted } = run([
      voiceEvent("ready"),
      voiceEvent("transcribing", { segment: 1 }),
      voiceEvent("final", { segment: 1, text: "。，  " }),
      voiceEvent("final", { segment: 2, text: "" }),
      voiceEvent("final", { segment: 3, text: "ok." }),
    ]);
    expect(inserted).toEqual(["ok."]);
    expect(pendingCount(state)).toBe(0);
  });

  it("records a failed segment without stopping and clears it on the next result", () => {
    const failed = run([
      voiceEvent("ready"),
      voiceEvent("transcribing", { segment: 1 }),
      voiceEvent("segment_failed", {
        segment: 1,
        code: ERROR_CODE.VOICE_ASR_TIMEOUT,
        text: "timeout",
      }),
    ]);
    expect(failed.state.phase).toBe("recording");
    expect(failed.state.segmentErrorCode).toBe(ERROR_CODE.VOICE_ASR_TIMEOUT);
    expect(pendingCount(failed.state)).toBe(0);
    const next = run([voiceEvent("final", { segment: 2, text: "好" })], failed.state);
    expect(next.state.segmentErrorCode).toBeNull();
  });

  it("shows and clears the countdown with its reason", () => {
    const shown = run([
      voiceEvent("ready"),
      voiceEvent("countdown", { code: VOICE_END_CODE.SESSION_LIMIT, remainingMs: 59_000 }),
    ]);
    expect(shown.state.countdown).toEqual({
      reason: VOICE_END_CODE.SESSION_LIMIT,
      remainingMs: 59_000,
    });
    const cleared = run([voiceEvent("countdown")], shown.state);
    expect(cleared.state.countdown).toBeNull();
    const idle = run([voiceEvent("countdown", { code: "OTHER", remainingMs: 3_000 })]);
    expect(idle.state.countdown?.reason).toBe(VOICE_END_CODE.IDLE);
  });

  it("finishes, waits for the rest and returns to idle when ended", () => {
    const finishing = run([
      voiceEvent("ready"),
      voiceEvent("transcribing", { segment: 1 }),
      voiceEvent("finishing", { code: VOICE_END_CODE.IDLE }),
    ]);
    expect(finishing.state.phase).toBe("finishing");
    expect(isDictationActive(finishing.state)).toBe(true);
    const done = run(
      [voiceEvent("final", { segment: 1, text: "尾巴" }), voiceEvent("ended")],
      finishing.state,
    );
    expect(done.inserted).toEqual(["尾巴"]);
    expect(done.state).toEqual(DICTATION_IDLE);
  });

  it("goes back to idle when cancelled", () => {
    const { state } = run([voiceEvent("ready"), voiceEvent("cancelled")]);
    expect(state).toEqual(DICTATION_IDLE);
  });

  it("keeps only the latest waveform history", () => {
    const levels = Array.from({ length: VOICE_LEVEL_HISTORY + 5 }, (_, i) =>
      voiceEvent("level", { level: i / 100 }),
    );
    const { state } = run([voiceEvent("ready"), ...levels]);
    expect(state.levels).toHaveLength(VOICE_LEVEL_HISTORY);
  });

  it("ignores events of another session and events after going idle", () => {
    const own = run([voiceEvent("ready")]).state;
    expect(reduceDictationEvent(own, voiceEvent("ended", { sessionId: "other" })).state).toBe(own);
    expect(reduceDictationEvent(DICTATION_IDLE, voiceEvent("final", { text: "x" })).insert).toBe(
      null,
    );
  });

  it("falls back to the generic code when an error has none", () => {
    const { state } = run([voiceEvent("ready"), voiceEvent("error", { text: "boom" })]);
    expect(state.phase).toBe("error");
    expect(state.errorCode).toBe(ERROR_CODE.VOICE_INPUT_FAILED);
    expect(state.errorDetail).toBe("boom");
  });
});

describe("dictationErrorKey", () => {
  it("maps known codes and falls back to the generic message", () => {
    expect(dictationErrorKey(ERROR_CODE.VOICE_INPUT_NO_SPEECH)).toBe("voiceInput.error.noSpeech");
    expect(dictationErrorKey(ERROR_CODE.VOICE_INPUT_NO_AUDIO)).toBe("voiceInput.error.noAudio");
    expect(dictationErrorKey(ERROR_CODE.VOICE_ASR_TIMEOUT)).toBe("voiceInput.error.network");
    expect(dictationErrorKey("UNKNOWN")).toBe("voiceInput.error.failed");
  });

  it("gives the macOS microphone permission its own message", () => {
    expect(dictationErrorKey(ERROR_CODE.VOICE_INPUT_PERMISSION_DENIED)).toBe(
      "voiceInput.error.permissionDenied",
    );
  });
});
