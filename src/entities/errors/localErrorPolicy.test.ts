import { describe, expect, it } from "vitest";
import enUS from "../../i18n/locales/en-US/chat.json";
import zhCN from "../../i18n/locales/zh-CN/chat.json";
import { ERROR_CODE } from "../../platform/errorCodes";
import { createDabErrorDetail } from "./dabError";
import { DAB_ERROR_CATALOG, decideDabError } from "./dabErrorPolicy";
import { HOST_CHAT_ERROR_CODE, LOCAL_ERROR_CODE } from "./localErrorCodes";
import { LOCAL_ERROR_CATALOG } from "./localErrorPolicy";

const UNKNOWN_TEXT_KEY = "errors.codes.unknown";

function decide(code: string) {
  return decideDabError(createDabErrorDetail(code, "C:\\Users\\alice\\db.sqlite failed", {}));
}

describe("local error catalog", () => {
  it("registers every local and host chat code exactly once, disjoint from DAB codes", () => {
    const expected = [
      ...Object.values(LOCAL_ERROR_CODE),
      ...Object.values(HOST_CHAT_ERROR_CODE),
    ].sort();
    expect(Object.keys(LOCAL_ERROR_CATALOG).sort()).toEqual(expected);
    for (const code of expected) expect(DAB_ERROR_CATALOG).not.toHaveProperty(code);
  });

  it("ships zh-CN and en-US text for every local textKey", () => {
    const locales = { "zh-CN": zhCN, "en-US": enUS } as Record<string, Record<string, string>>;
    for (const [locale, table] of Object.entries(locales)) {
      for (const definition of Object.values(LOCAL_ERROR_CATALOG)) {
        const text = table[definition.textKey]?.trim() ?? "";
        expect(text.length, `${locale} missing ${definition.textKey}`).toBeGreaterThan(0);
      }
    }
  });

  it("resolves frontend local codes to their dedicated text", () => {
    expect(decide(LOCAL_ERROR_CODE.THREAD_SAVE_FAILED)).toMatchObject({
      known: true,
      textKey: "errors.codes.threadSaveFailed",
      canRetry: false,
    });
    expect(decide(LOCAL_ERROR_CODE.THREAD_HYDRATION_FAILED).textKey).toBe(
      "errors.codes.threadHydrationFailed",
    );
    expect(decide(LOCAL_ERROR_CODE.MODE_SWITCH_FAILED).textKey).toBe(
      "errors.codes.modeSwitchFailed",
    );
    expect(decide(LOCAL_ERROR_CODE.THREAD_FORK_FAILED).textKey).toBe(
      "errors.codes.threadForkFailed",
    );
  });

  it("resolves the sidecar skill-result codes to dedicated, non-retryable text (Q279)", () => {
    expect(decide(LOCAL_ERROR_CODE.SKILL_RESULT_RETRY_FAILED)).toMatchObject({
      known: true,
      textKey: "errors.codes.skillResultRetryFailed",
      canRetry: false,
      pausesQueue: false,
    });
    expect(decide(LOCAL_ERROR_CODE.SKILL_RESULT_UNLOCATABLE)).toMatchObject({
      known: true,
      textKey: "errors.codes.skillResultUnlocatable",
      canRetry: false,
      pausesQueue: true,
    });
  });

  it("resolves the sidecar empty-arguments loop code to dedicated text and pauses the queue", () => {
    expect(decide(LOCAL_ERROR_CODE.TOOL_ARGUMENTS_EMPTY_LOOP)).toMatchObject({
      known: true,
      textKey: "errors.codes.toolArgumentsEmptyLoop",
      canRetry: false,
      pausesQueue: true,
    });
  });

  it("lets the sidecar cache-boundary code retry only when the frame says retryable", () => {
    const code = LOCAL_ERROR_CODE.CACHE_BOUNDARY_PERSIST_FAILED;
    const retryable = createDabErrorDetail(code, "cache boundary failed", { retryable: true });
    expect(decideDabError(retryable)).toMatchObject({
      known: true,
      textKey: "errors.codes.cacheBoundaryPersistFailed",
      canRetry: true,
      pausesQueue: true,
    });
    expect(decide(code)).toMatchObject({ known: true, canRetry: false });
  });

  it("resolves common host codes via the generated host constants", () => {
    expect(decide(ERROR_CODE.SIDECAR_OP_FAILED)).toMatchObject({
      known: true,
      textKey: "errors.codes.sidecarOpFailed",
    });
    expect(decide(ERROR_CODE.AGENT_OP_FAILED).textKey).toBe("errors.codes.agentOpFailed");
    expect(decide(ERROR_CODE.SCOPE_STALE).textKey).toBe("errors.codes.scopeStale");
    expect(decide(ERROR_CODE.SCOPE_WRITE_FROZEN).textKey).toBe("errors.codes.scopeWriteFrozen");
    expect(decide(ERROR_CODE.MAINTENANCE_ACTIVE).textKey).toBe("errors.codes.maintenanceActive");
  });

  it("gives the host credential code its own text instead of unknown (P-006)", () => {
    expect(decide("CREDENTIAL_NOT_AUTHENTICATED")).toMatchObject({
      known: true,
      canRetry: false,
      textKey: "errors.codes.credentialNotAuthenticated",
    });
  });

  it("declares pausesQueue on every DAB and local entry, failing closed for unknown", () => {
    for (const definition of [
      ...Object.values(DAB_ERROR_CATALOG),
      ...Object.values(LOCAL_ERROR_CATALOG),
    ]) {
      expect(typeof definition.pausesQueue, definition.textKey).toBe("boolean");
    }
    expect(decide("SOMETHING_NEW").pausesQueue).toBe(true);
    expect(decide(LOCAL_ERROR_CODE.THREAD_SAVE_FAILED).pausesQueue).toBe(false);
    expect(decide(LOCAL_ERROR_CODE.MODE_SWITCH_FAILED).pausesQueue).toBe(true);
  });

  it("still falls back to unknown for empty and unregistered host codes", () => {
    expect(decide("")).toMatchObject({ known: false, textKey: UNKNOWN_TEXT_KEY });
    expect(decide("SOME_OTHER_HOST_CODE")).toMatchObject({
      known: false,
      textKey: UNKNOWN_TEXT_KEY,
    });
  });
});
