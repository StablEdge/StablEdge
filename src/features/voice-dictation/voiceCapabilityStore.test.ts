import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { resetVoiceCapabilityForTests, useVoiceCapability } from "./voiceCapabilityStore";

const invokeCmdMock = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));

beforeEach(() => {
  invokeCmdMock.mockReset();
  resetVoiceCapabilityForTests();
});

describe("useVoiceCapability", () => {
  it("caches the capability and shares concurrent loads", async () => {
    invokeCmdMock.mockResolvedValue({ available: true, reason: null });
    const { load } = useVoiceCapability.getState();
    const [a, b] = await Promise.all([load(), load()]);
    expect(a).toEqual({ available: true, reason: null });
    expect(b).toBe(a);
    await load();
    expect(invokeCmdMock).toHaveBeenCalledTimes(1);
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.VOICE_ASR_CAPABILITY, { refresh: false });
  });

  it("force reloads through the host cache", async () => {
    invokeCmdMock.mockResolvedValue({ available: false, reason: "disabled" });
    await useVoiceCapability.getState().load();
    await useVoiceCapability.getState().load(true);
    expect(invokeCmdMock).toHaveBeenLastCalledWith(CMD.VOICE_ASR_CAPABILITY, { refresh: true });
    expect(useVoiceCapability.getState().capability?.reason).toBe("disabled");
  });

  it("folds unexpected failures into an unavailable state", async () => {
    invokeCmdMock.mockRejectedValue(new Error("boom"));
    const result = await useVoiceCapability.getState().load();
    expect(result).toEqual({ available: false, reason: "other" });
    expect(useVoiceCapability.getState().loading).toBe(false);
  });
});
