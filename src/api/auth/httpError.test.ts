import { describe, expect, it } from "vitest";
import { DAB_ERROR_CODE, DabHttpError } from "../../entities/errors";
import { extractHttpFailure, parseDabFailureResponse } from "./httpError";

describe("HTTP error normalization", () => {
  it("keeps the complete safe DAB envelope", async () => {
    const response = new Response(
      JSON.stringify({
        detail: {
          code: DAB_ERROR_CODE.PROVIDER_RATE_LIMITED,
          message: "busy",
          retryable: true,
          upstream_service: "model-hub",
          upstream_http_status: 429,
          request_id: "dab-1",
        },
      }),
      { status: 429, headers: { "content-type": "application/json" } },
    );

    const error = await extractHttpFailure(response);
    expect(error).toBeInstanceOf(DabHttpError);
    expect((error as DabHttpError).detail).toMatchObject({
      code: DAB_ERROR_CODE.PROVIDER_RATE_LIMITED,
      retryable: true,
      upstreamService: "model-hub",
      upstreamHttpStatus: 429,
      requestId: "dab-1",
    });
  });

  it("can inspect a cloned response without consuming the body", async () => {
    const response = new Response(
      JSON.stringify({ detail: { code: "FUTURE_CODE", message: "future", retryable: false } }),
      { status: 400 },
    );
    expect((await parseDabFailureResponse(response))?.code).toBe("FUTURE_CODE");
    expect(await response.json()).toEqual({
      detail: { code: "FUTURE_CODE", message: "future", retryable: false },
    });
  });

  it("keeps legacy short text fallback", async () => {
    const error = await extractHttpFailure(new Response("gateway unavailable", { status: 502 }));
    expect(error.message).toBe("gateway unavailable (HTTP 502)");
  });
});
