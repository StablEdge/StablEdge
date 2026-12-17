import { describe, expect, it } from "vitest";
import {
  SIDECAR_PROTOCOL_REASON,
  SidecarProtocolError,
  expectSidecarNoContent,
  readSidecarEnvelope,
} from "./sidecarProtocol";

function reasonOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof SidecarProtocolError ? error.reason : "other";
  }
  return undefined;
}

describe("expectSidecarNoContent", () => {
  it("accepts 204 and empty bodies", () => {
    expect(expectSidecarNoContent(204, "ignored")).toBeUndefined();
    expect(expectSidecarNoContent(200, "")).toBeUndefined();
    expect(expectSidecarNoContent(200, undefined)).toBeUndefined();
  });

  it("rejects non-JSON 2xx content", () => {
    expect(reasonOf(() => expectSidecarNoContent(200, "<html>"))).toBe(
      SIDECAR_PROTOCOL_REASON.NOT_JSON,
    );
  });
});

describe("readSidecarEnvelope", () => {
  it("returns valid envelopes, including null data", () => {
    expect(readSidecarEnvelope(200, '{"success":true,"data":null}')).toEqual({
      success: true,
      data: null,
    });
  });

  it("throws protocol errors for malformed 2xx bodies", () => {
    expect(reasonOf(() => readSidecarEnvelope(200, "{oops"))).toBe(
      SIDECAR_PROTOCOL_REASON.INVALID_JSON,
    );
    expect(reasonOf(() => readSidecarEnvelope(200, "null"))).toBe(
      SIDECAR_PROTOCOL_REASON.NOT_OBJECT,
    );
    expect(reasonOf(() => readSidecarEnvelope(200, "[1]"))).toBe(
      SIDECAR_PROTOCOL_REASON.NOT_OBJECT,
    );
    expect(reasonOf(() => readSidecarEnvelope(200, '{"success":true}'))).toBe(
      SIDECAR_PROTOCOL_REASON.MISSING_DATA,
    );
  });

  it("leaves non-2xx bodies to the HTTP error path", () => {
    expect(readSidecarEnvelope(500, "{oops")).toEqual({});
    expect(readSidecarEnvelope(502, "null")).toEqual({});
  });
});
