import { beforeEach, describe, expect, it, vi } from "vitest";

import { CMD } from "./commands";

const invokeCommandMock = vi.hoisted(() => vi.fn());
const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("./invoke", () => ({
  invokeCmd: invokeCmdMock,
  invokeCommand: invokeCommandMock,
}));

import { SidecarHttpError, sidecarFetch } from "./sidecar";
import { onSidecarHttpError } from "./sidecarErrorObserver";

const OBSERVED_CODE = "KNOWLEDGE_PASSWORD_CHANGE_REQUIRED";

describe("platform/sidecar Host proxy transport", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("webview fetch must not run"))),
    );
  });

  it("routes JSON sidecar calls through Host command instead of WebView fetch", async () => {
    invokeCommandMock.mockResolvedValueOnce({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true, data: { ok: true } }),
    });

    await expect(sidecarFetch("/api/v1/agent/usage/thread-1")).resolves.toEqual({ ok: true });

    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(invokeCommandMock).toHaveBeenCalledWith(CMD.SIDECAR_JSON_REQUEST, {
      request: {
        method: "GET",
        path: "/api/v1/agent/usage/thread-1",
        body: undefined,
        headers: [],
      },
    });
  });

  it("routes KB FormData upload through dedicated Host multipart command", async () => {
    const form = new FormData();
    form.append("file", new File(["hello"], "notes.txt", { type: "text/plain" }));
    form.append("path", "/docs");
    invokeCommandMock.mockResolvedValueOnce({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true, data: { path: "/docs/notes.txt" } }),
    });

    await expect(
      sidecarFetch("/api/v1/kb/upload", {
        method: "POST",
        body: form,
      }),
    ).resolves.toEqual({ path: "/docs/notes.txt" });

    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(invokeCommandMock).toHaveBeenCalledWith(CMD.SIDECAR_KB_UPLOAD, {
      request: {
        filename: "notes.txt",
        path: "/docs",
        contentBase64: btoa("hello"),
      },
    });
  });

  it("preserves FastAPI detail and HTTP status for Harness conflicts", async () => {
    invokeCommandMock.mockResolvedValueOnce({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ detail: "stale Harness revision: expected 4, current 5" }),
    });

    const error = await sidecarFetch("/api/v1/agent/harness/abandon").catch((value) => value);

    expect(error).toBeInstanceOf(SidecarHttpError);
    expect(error).toMatchObject({
      status: 409,
      message: "stale Harness revision: expected 4, current 5",
      detail: "stale Harness revision: expected 4, current 5",
      category: "harness_stale_revision",
    });
  });

  it.each([
    ["CAS_STATE_CONFLICT", "compare_and_swap failed", "local_cas_conflict"],
    ["PROMPT_CACHE_PREFIX_CONFLICT", "prompt cache epoch mismatch", "dab_prompt_cache_conflict"],
    ["QUOTA_CONFLICT", "quota reservation denied", "quota_or_permission_conflict"],
    ["CONFLICT", "unrecognized conflict", "unknown_conflict"],
  ])("classifies 409 code %s (%s) as %s", async (code, detail, category) => {
    invokeCommandMock.mockResolvedValueOnce({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        detail: {
          status: 409,
          category,
          code,
          detail,
          request_id: "req-409",
          attempt_id: "attempt-1",
        },
      }),
    });

    const error = (await sidecarFetch("/api/v1/agent/test").catch(
      (value) => value,
    )) as SidecarHttpError;

    expect(error).toMatchObject({
      status: 409,
      code,
      detail,
      category,
      requestId: "req-409",
      attemptId: "attempt-1",
    });
  });

  it.each([
    [500, { detail: "backend failed", category: "unknown_conflict" }, "upstream_http_error"],
    [200, { success: false, error: "local processing failed" }, "internal_error"],
  ])("does not label HTTP %s as an unknown conflict", async (status, body, category) => {
    invokeCommandMock.mockResolvedValueOnce({
      status,
      contentType: "application/json",
      body: JSON.stringify(body),
    });

    const error = (await sidecarFetch("/api/v1/agent/test").catch(
      (value) => value,
    )) as SidecarHttpError;

    expect(error.category).toBe(category);
    expect(error.category).not.toBe("unknown_conflict");
  });

  it("redacts paths, credentials and base64 from propagated detail", async () => {
    invokeCommandMock.mockResolvedValueOnce({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        detail: `prompt cache conflict C:\\Users\\alice\\secret.txt api_key=secret ${"A".repeat(120)}`,
      }),
    });

    const error = (await sidecarFetch("/api/v1/agent/test").catch(
      (value) => value,
    )) as SidecarHttpError;

    expect(error.message).toContain("[REDACTED_PATH]");
    expect(error.message).toContain("[REDACTED]");
    expect(error.message).toContain("[REDACTED_BASE64]");
    expect(error.message).not.toContain("alice");
    expect(error.message).not.toContain("api_key=secret");
  });

  it("broadcasts the structured error to observers before throwing it unchanged", async () => {
    invokeCommandMock.mockResolvedValueOnce({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({
        success: false,
        error: "password change required",
        code: OBSERVED_CODE,
      }),
    });
    const observed: unknown[] = [];
    const unsubscribe = [
      onSidecarHttpError(() => {
        throw new Error("observer boom");
      }),
      onSidecarHttpError((error) => observed.push(error)),
    ];

    const error = await sidecarFetch("/api/v1/kb/tree").catch((value: unknown) => value);
    for (const off of unsubscribe) off();

    expect(error).toBeInstanceOf(SidecarHttpError);
    expect(error).toMatchObject({ status: 403, code: OBSERVED_CODE });
    expect(observed).toEqual([error]);
  });
});
