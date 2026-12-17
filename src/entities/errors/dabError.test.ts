import { describe, expect, it } from "vitest";
import enUS from "../../i18n/locales/en-US/chat.json";
import zhCN from "../../i18n/locales/zh-CN/chat.json";
import zhTW from "../../i18n/locales/zh-TW/chat.json";
import {
  DAB_ERROR_CODE,
  createDabErrorDetail,
  parseDabDetailEnvelope,
  parseDabSseError,
  parseDabUpstreamError,
} from "./dabError";
import {
  DAB_ERROR_CATALOG,
  decideDabError,
  isDesktopCredentialStale,
  shouldRefreshUserToken,
} from "./dabErrorPolicy";

describe("DAB error contract", () => {
  it("registers every known code with text and policy", () => {
    expect(Object.keys(DAB_ERROR_CATALOG).sort()).toEqual(Object.values(DAB_ERROR_CODE).sort());
    for (const definition of Object.values(DAB_ERROR_CATALOG)) {
      expect(definition.textKey).toMatch(/^errors\.codes\./);
      expect(definition.actions.length).toBeGreaterThan(0);
    }
  });

  it("parses and bounds the HTTP detail envelope", () => {
    const parsed = parseDabDetailEnvelope({
      detail: {
        code: DAB_ERROR_CODE.PROVIDER_RATE_LIMITED,
        message: ` overloaded ${"x".repeat(2_000)} `,
        retryable: true,
        upstream_service: "model-hub",
        upstream_http_status: 429,
        upstream_trace_id: "trace-1",
        upstream_request_id: "request-upstream",
        request_id: "request-dab",
        attempt_id: "attempt-1",
        settlement_event_uuid: "e".repeat(32),
        upstream_error: { authorization: "must-not-be-read" },
      },
    });

    expect(parsed).toMatchObject({
      code: DAB_ERROR_CODE.PROVIDER_RATE_LIMITED,
      retryable: true,
      upstreamService: "model-hub",
      upstreamHttpStatus: 429,
      upstreamTraceId: "trace-1",
      upstreamRequestId: "request-upstream",
      requestId: "request-dab",
      attemptId: "attempt-1",
      settlementEventUuid: "e".repeat(32),
    });
    expect(createDabErrorDetail("X", "y").settlementEventUuid).toBeNull();
    expect(parsed?.message.length).toBeLessThanOrEqual(1_000);
    // `upstream_error` 里没有白名单键 ⇒ 不暴露任何东西（authorization 绝不被读）。
    expect(parsed?.upstreamError).toBeNull();
    expect(JSON.stringify(parsed)).not.toContain("must-not-be-read");
  });

  it("reads only whitelisted numeric / code fields from upstream_error", () => {
    const context = parseDabSseError({
      type: "error",
      code: DAB_ERROR_CODE.CONTEXT_TIER_LIMIT_EXCEEDED,
      message: "too large",
      retryable: false,
      upstream_error: {
        estimated_tokens: 214000,
        context_window_tokens: "200000",
        authorization: "x",
        message: "raw provider text",
        messages: [{ content: "private" }],
      },
    });
    expect(context?.upstreamError).toEqual({
      estimatedTokens: 214000,
      contextWindowTokens: 200000,
      violationCount: null,
      violations: null,
      originalErrorCode: null,
    });
    expect(JSON.stringify(context)).not.toContain("private");
    expect(JSON.stringify(context)).not.toContain("raw provider text");

    const history = parseDabDetailEnvelope({
      detail: {
        code: DAB_ERROR_CODE.INVALID_TOOL_HISTORY,
        message: "broken",
        upstream_error: {
          violation_count: 2,
          violations: [
            { message_index: 7, message: "orphan tool_result" },
            { message_index: "9" },
            { message: "no index -> dropped" },
          ],
        },
      },
    });
    expect(history?.upstreamError).toMatchObject({
      violationCount: 2,
      violations: [{ messageIndex: 7 }, { messageIndex: 9 }],
    });

    const flood = parseDabUpstreamError({
      violations: Array.from({ length: 100 }, (_, i) => ({ message_index: i })),
    });
    expect(flood?.violations).toHaveLength(20);

    expect(parseDabUpstreamError({ original_error_code: "PROVIDER_READ_TIMEOUT" })).toMatchObject({
      originalErrorCode: "PROVIDER_READ_TIMEOUT",
    });
    // 非法短码 / 布尔伪数值不透传；空投影为 null。
    expect(
      parseDabUpstreamError({ original_error_code: "not a code / spaces", estimated_tokens: true }),
    ).toBeNull();
    expect(parseDabUpstreamError("string")).toBeNull();
    expect(createDabErrorDetail("X", "y").upstreamError).toBeNull();
  });

  it("maps gateway transport codes to bounded/backoff retry and non-retryable ones to none", () => {
    const retryable = (code: string) =>
      decideDabError(createDabErrorDetail(code, "x", { retryable: true }));
    expect(retryable(DAB_ERROR_CODE.PROVIDER_OVERLOADED)).toMatchObject({
      known: true,
      retryMode: "backoff",
      canRetry: true,
      textKey: "errors.codes.providerOverloaded",
    });
    for (const code of [
      DAB_ERROR_CODE.PROVIDER_CONNECT_TIMEOUT,
      DAB_ERROR_CODE.PROVIDER_READ_TIMEOUT,
      DAB_ERROR_CODE.PROVIDER_CONNECTION_FAILED,
      DAB_ERROR_CODE.PROVIDER_UPSTREAM_DISCONNECTED,
      DAB_ERROR_CODE.MCP_TIMEOUT,
      DAB_ERROR_CODE.MCP_TOOL_CALL_FAILED,
    ]) {
      expect(retryable(code)).toMatchObject({ known: true, retryMode: "bounded", canRetry: true });
    }
    // 网关语义 retryable=false：即便 DAB 标了 retryable 也不自动重试，但保留手动重试按钮。
    expect(retryable(DAB_ERROR_CODE.PROVIDER_RESPONSE_INCOMPLETE)).toMatchObject({
      retryMode: "none",
      canRetry: false,
      actions: ["retry", "dismiss"],
    });
    expect(retryable(DAB_ERROR_CODE.INVALID_TOOL_HISTORY)).toMatchObject({
      retryMode: "none",
      canRetry: false,
      actions: ["new_conversation", "dismiss"],
      textKey: "errors.codes.invalidToolHistory",
    });
    expect(retryable(DAB_ERROR_CODE.MODEL_NOT_AVAILABLE)).toMatchObject({
      retryMode: "none",
      canRetry: false,
      actions: ["dismiss"],
    });
    expect(retryable(DAB_ERROR_CODE.IDEMPOTENCY_KEY_EXPIRED)).toMatchObject({
      retryMode: "none",
      canRetry: false,
    });
  });

  it("ships a chat.json text for every catalog textKey in all three locales", () => {
    const locales = { "zh-CN": zhCN, "zh-TW": zhTW, "en-US": enUS } as Record<
      string,
      Record<string, string>
    >;
    for (const [locale, table] of Object.entries(locales)) {
      for (const definition of Object.values(DAB_ERROR_CATALOG)) {
        expect(table[definition.textKey], `${locale} missing ${definition.textKey}`).toEqual(
          expect.any(String),
        );
        expect(
          table[definition.textKey]?.trim().length,
          `${locale} empty ${definition.textKey}`,
        ).toBeGreaterThan(0);
      }
      expect(table["errors.codes.unknown"]).toEqual(expect.any(String));
    }
  });

  it("parses SSE errors but rejects non-error frames", () => {
    expect(parseDabSseError({ type: "done", code: "x" })).toBeNull();
    expect(
      parseDabSseError({
        type: "error",
        code: DAB_ERROR_CODE.MODEL_NOT_FOUND,
        message: "gone",
        retryable: false,
      }),
    ).toMatchObject({
      code: DAB_ERROR_CODE.MODEL_NOT_FOUND,
      retryable: false,
    });
  });

  it("fails closed for unknown and missing retryability", () => {
    expect(decideDabError(createDabErrorDetail("FUTURE_CODE", "future"))).toMatchObject({
      known: false,
      canRetry: false,
      textKey: "errors.codes.unknown",
    });
    expect(
      decideDabError(
        createDabErrorDetail(DAB_ERROR_CODE.PROVIDER_CALL_FAILED, "failed", {
          retryable: null,
        }),
      ).canRetry,
    ).toBe(false);
  });

  it("maps encryption Skill rejections to specific text and a new-conversation exit", () => {
    // DAB api/03 信封：`category` 是粗分类，`code` 才是目录键；sidecar 透传后这里只看 code。
    const marker = parseDabSseError({
      type: "error",
      error: "encryption skill tool result could not be resolved",
      status: 400,
      category: "dab_encryption_skill",
      code: DAB_ERROR_CODE.ENCRYPTION_SKILL_MARKER_INVALID,
      detail: "marker payload is not JSON",
      provider_dispatched: false,
    });
    expect(marker?.status).toBe(400);
    expect(decideDabError(marker!)).toMatchObject({
      known: true,
      canRetry: false,
      textKey: "errors.codes.encryptionSkillMarkerInvalid",
      actions: ["new_conversation", "dismiss"],
    });
    expect(
      decideDabError(createDabErrorDetail(DAB_ERROR_CODE.SKILL_EXECUTION_FORBIDDEN, "no")),
    ).toMatchObject({ textKey: "errors.codes.skillExecutionForbidden", actions: ["dismiss"] });
    expect(
      decideDabError(
        createDabErrorDetail(DAB_ERROR_CODE.SKILL_AUTHORITY_UNAVAILABLE, "ub down", {
          retryable: true,
        }),
      ),
    ).toMatchObject({ retryMode: "bounded", canRetry: true });
  });

  it("never refreshes the user token for upstream or service-auth failures", () => {
    expect(
      shouldRefreshUserToken(
        401,
        createDabErrorDetail(DAB_ERROR_CODE.PROVIDER_AUTH_FAILED, "provider", {
          upstreamHttpStatus: 401,
        }),
      ),
    ).toBe(false);
    expect(
      shouldRefreshUserToken(
        401,
        createDabErrorDetail(DAB_ERROR_CODE.COMPANY_SCOPE_AUTH_FAILED, "scope"),
      ),
    ).toBe(false);
    expect(shouldRefreshUserToken(401, createDabErrorDetail("", "jwt expired"))).toBe(true);
  });

  it("does not refresh when refresh cannot possibly help", () => {
    for (const code of [
      DAB_ERROR_CODE.DESKTOP_TOKEN_INVALID,
      DAB_ERROR_CODE.DESKTOP_SESSION_REVOKED,
    ]) {
      expect(shouldRefreshUserToken(401, createDabErrorDetail(code, "gone"))).toBe(false);
    }
    expect(
      shouldRefreshUserToken(401, createDabErrorDetail(DAB_ERROR_CODE.DESKTOP_TOKEN_EXPIRED, "e")),
    ).toBe(true);
  });

  it("keeps the top-level status from an SSE error frame", () => {
    expect(
      parseDabSseError({
        type: "error",
        status: 401,
        code: DAB_ERROR_CODE.DESKTOP_TOKEN_EXPIRED,
        message: "desktop access token expired",
        retryable: true,
      }),
    ).toMatchObject({ status: 401, code: DAB_ERROR_CODE.DESKTOP_TOKEN_EXPIRED });
    expect(parseDabSseError({ type: "error", code: "X", message: "no status" })?.status).toBeNull();
  });

  it("gates stream auto-retry fail-closed on the expired-token code alone", () => {
    expect(
      isDesktopCredentialStale(
        createDabErrorDetail(DAB_ERROR_CODE.DESKTOP_TOKEN_EXPIRED, "expired", { status: 401 }),
      ),
    ).toBe(true);

    // 裸 401 / 未知 code / provider 401 / 会话撤销都不得触发自动重放。
    expect(isDesktopCredentialStale(createDabErrorDetail("", "jwt expired", { status: 401 }))).toBe(
      false,
    );
    expect(isDesktopCredentialStale(createDabErrorDetail("FUTURE_401", "?"))).toBe(false);
    expect(
      isDesktopCredentialStale(
        createDabErrorDetail(DAB_ERROR_CODE.DESKTOP_TOKEN_EXPIRED, "provider", {
          upstreamHttpStatus: 401,
        }),
      ),
    ).toBe(false);
    expect(
      isDesktopCredentialStale(createDabErrorDetail(DAB_ERROR_CODE.DESKTOP_SESSION_REVOKED, "x")),
    ).toBe(false);
    expect(isDesktopCredentialStale(null)).toBe(false);
  });
});
