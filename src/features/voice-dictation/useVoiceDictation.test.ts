// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VoiceInputEvent } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { VOICE_ACTIVITY_THROTTLE_MS, VOICE_PAUSE_DEFAULT_MS } from "./constants";
import { useVoiceDictation } from "./useVoiceDictation";

const invokeCmdMock = vi.hoisted(() => vi.fn());
const handlers = vi.hoisted(() => [] as Array<(event: { payload: unknown }) => void>);

vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: invokeCmdMock,
}));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: (_name: string, handler: (event: { payload: unknown }) => void) => {
    handlers.push(handler);
    return Promise.resolve(() => {
      handlers.splice(handlers.indexOf(handler), 1);
    });
  },
}));

function emit(kind: VoiceInputEvent["kind"], extra: Partial<VoiceInputEvent> = {}) {
  const payload: VoiceInputEvent = {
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
  act(() => handlers.forEach((handler) => handler({ payload })));
}

function calls(cmd: string) {
  return invokeCmdMock.mock.calls.filter(([name]) => name === cmd);
}

async function recordingHook(onText: (text: string) => void = vi.fn(), pauseMs?: number) {
  invokeCmdMock.mockResolvedValue({ sessionId: "s1" });
  const hook = renderHook(() => useVoiceDictation({ enabled: true, onText, pauseMs }));
  await waitFor(() => expect(handlers).toHaveLength(1));
  await act(() => hook.result.current.start());
  emit("ready");
  return hook;
}

beforeEach(() => {
  invokeCmdMock.mockReset();
  handlers.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useVoiceDictation", () => {
  it("starts with the default pause and inserts every segment in order", async () => {
    const onText = vi.fn();
    const { result } = await recordingHook(onText);
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.VOICE_INPUT_START, {
      request: { autoStopSilenceMs: VOICE_PAUSE_DEFAULT_MS },
    });
    expect(result.current.state.sessionId).toBe("s1");
    expect(result.current.state.phase).toBe("recording");

    emit("transcribing", { segment: 1 });
    emit("final", { segment: 1, text: " 你好 " });
    emit("final", { segment: 2, text: "世界" });
    expect(onText.mock.calls).toEqual([["你好"], ["世界"]]);
    expect(result.current.state.phase).toBe("recording");
    emit("ended");
    expect(result.current.state.phase).toBe("idle");
  });

  it("passes the pause from settings", async () => {
    await recordingHook(vi.fn(), 1_000);
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.VOICE_INPUT_START, {
      request: { autoStopSilenceMs: 1_000 },
    });
  });

  it("shows the start error without opening a session", async () => {
    invokeCmdMock.mockRejectedValue(
      new CommandError({
        code: ERROR_CODE.VOICE_ASR_DISABLED,
        message: "off",
        retryable: false,
      } as ConstructorParameters<typeof CommandError>[0]),
    );
    const { result } = renderHook(() => useVoiceDictation({ enabled: true, onText: vi.fn() }));
    await act(() => result.current.start());
    expect(result.current.state.phase).toBe("error");
    expect(result.current.state.errorCode).toBe(ERROR_CODE.VOICE_ASR_DISABLED);
    act(() => result.current.dismissError());
    expect(result.current.state.phase).toBe("idle");
  });

  it("cancel returns to idle at once and ignores later results", async () => {
    const onText = vi.fn();
    const { result } = await recordingHook(onText);
    await act(() => result.current.cancel());
    expect(result.current.state.phase).toBe("idle");
    expect(calls(CMD.VOICE_INPUT_CANCEL)).toHaveLength(1);
    emit("final", { segment: 1, text: "迟到" });
    expect(onText).not.toHaveBeenCalled();
  });

  it("throttles typing activity while recording", async () => {
    const { result } = await recordingHook();
    vi.useFakeTimers();
    act(() => result.current.noteActivity());
    act(() => result.current.noteActivity());
    expect(calls(CMD.VOICE_INPUT_ACTIVITY)).toHaveLength(1);
    vi.advanceTimersByTime(VOICE_ACTIVITY_THROTTLE_MS);
    act(() => result.current.noteActivity());
    expect(calls(CMD.VOICE_INPUT_ACTIVITY)).toHaveLength(2);
  });

  it("finishThen runs at once when idle", () => {
    const { result } = renderHook(() => useVoiceDictation({ enabled: true, onText: vi.fn() }));
    const action = vi.fn();
    act(() => result.current.finishThen(action));
    expect(action).toHaveBeenCalledTimes(1);
    expect(invokeCmdMock).not.toHaveBeenCalled();
  });

  it("finishThen stops, waits for the last segment and then runs the action", async () => {
    const order: string[] = [];
    const { result } = await recordingHook((text) => order.push(text));
    act(() => result.current.finishThen(() => order.push("send")));
    expect(result.current.sendPending).toBe(true);
    expect(calls(CMD.VOICE_INPUT_STOP)).toHaveLength(1);

    emit("finishing");
    emit("final", { segment: 1, text: "最后一段" });
    expect(order).toEqual(["最后一段"]);
    emit("ended");
    expect(order).toEqual(["最后一段", "send"]);
    expect(result.current.sendPending).toBe(false);
  });

  it("sends quietly when nothing was said before sending", async () => {
    const action = vi.fn();
    const { result } = await recordingHook();
    act(() => result.current.finishThen(action));
    emit("error", { code: ERROR_CODE.VOICE_INPUT_NO_SPEECH, text: "no speech" });
    expect(action).toHaveBeenCalledTimes(1);
    expect(result.current.state.phase).toBe("idle");
  });

  it("keeps the microphone permission error visible even when sending (mac)", async () => {
    // 宿主在等系统授权框时还没发 ready；被拒后报权限错误，不能像「没听到说话」那样被吞掉。
    invokeCmdMock.mockResolvedValue({ sessionId: "s1" });
    const action = vi.fn();
    const { result } = renderHook(() => useVoiceDictation({ enabled: true, onText: vi.fn() }));
    await waitFor(() => expect(handlers).toHaveLength(1));
    await act(() => result.current.start());
    expect(result.current.state.phase).toBe("starting");
    act(() => result.current.finishThen(action));
    emit("error", { code: ERROR_CODE.VOICE_INPUT_PERMISSION_DENIED, text: "denied" });
    expect(result.current.state.phase).toBe("error");
    expect(result.current.state.errorCode).toBe(ERROR_CODE.VOICE_INPUT_PERMISSION_DENIED);
    expect(result.current.sendPending).toBe(false);
  });

  it("cancel drops a pending send", async () => {
    const action = vi.fn();
    const { result } = await recordingHook();
    act(() => result.current.finishThen(action));
    await act(() => result.current.cancel());
    emit("ended");
    expect(action).not.toHaveBeenCalled();
    expect(result.current.sendPending).toBe(false);
  });

  it("cancels an open session on unmount", async () => {
    const { unmount } = await recordingHook();
    invokeCmdMock.mockClear();
    unmount();
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.VOICE_INPUT_CANCEL);
  });

  it("does nothing while disabled", async () => {
    const { result } = renderHook(() => useVoiceDictation({ enabled: false, onText: vi.fn() }));
    await act(() => result.current.start());
    expect(invokeCmdMock).not.toHaveBeenCalled();
    expect(handlers).toHaveLength(0);
  });
});
