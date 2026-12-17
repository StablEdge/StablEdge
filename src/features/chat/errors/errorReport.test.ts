import { describe, expect, it } from "vitest";
import { createDabErrorDetail, decideDabError } from "../../../entities/errors";
import {
  buildErrorReport,
  completeErrorReport,
  errorReportFileName,
  formatErrorReport,
  reportFallbackModels,
} from "./errorReport";

const detail = {
  ...createDabErrorDetail("SOMETHING_NEW", "upstream said no", { retryable: true }),
  requestId: "req-1",
  upstreamHttpStatus: 502,
};
const notice = {
  detail,
  decision: decideDabError(detail),
  streamId: "stream-9",
  createdAt: Date.UTC(2026, 9, 23, 8, 0, 0),
};

describe("formatErrorReport", () => {
  it("lists the diagnostic fields and skips empty ones", () => {
    const report = formatErrorReport(notice, {
      threadId: "thread-1",
      modelKey: "m1",
      appVersion: "1.2.3",
    });
    expect(report.split("\n")).toEqual([
      "time: 2026-10-23T08:00:00.000Z",
      "app: 1.2.3",
      "thread: thread-1",
      "stream: stream-9",
      "model: m1",
      "code: SOMETHING_NEW",
      "known: false",
      "message: upstream said no",
      "retryable: true",
      "request_id: req-1",
      "upstream_http_status: 502",
    ]);
  });

  it("adds the responding and tried models right after the selected model", () => {
    const report = formatErrorReport(notice, {
      threadId: "thread-1",
      modelKey: "m1",
      respondedModel: "m3",
      fallbackModels: ["m1", "m2", "m3"],
    });
    const lines = report.split("\n");
    const at = lines.indexOf("model: m1");
    expect(lines.slice(at, at + 4)).toEqual([
      "model: m1",
      "responded_model: m3",
      "fallback_models: m1 -> m2 -> m3",
      "code: SOMETHING_NEW",
    ]);
  });

  it("omits both rows when the turn never switched and reads them back", () => {
    const report = buildErrorReport(notice, { threadId: "t", modelKey: "m1", fallbackModels: [] });
    expect(report).not.toHaveProperty("responded_model");
    expect(report).not.toHaveProperty("fallback_models");
    expect(reportFallbackModels(report)).toEqual([]);
    expect(reportFallbackModels(undefined)).toEqual([]);
    expect(
      reportFallbackModels(buildErrorReport(notice, { threadId: "t", fallbackModels: ["a", "b"] })),
    ).toEqual(["a", "b"]);
  });

  it("puts product, channel, OS and arch right after the app version", () => {
    const report = formatErrorReport(notice, {
      threadId: null,
      appVersion: "0.4.5",
      product: "StablEdge",
      channel: "release",
      os: "Windows 11 10.0.22631",
      arch: "x86_64",
      platform: "windows-x86_64",
    });
    expect(report.split("\n").slice(0, 7)).toEqual([
      "time: 2026-10-23T08:00:00.000Z",
      "app: 0.4.5",
      "product: StablEdge",
      "channel: release",
      "os: Windows 11 10.0.22631",
      "arch: x86_64",
      "platform: windows-x86_64",
    ]);
  });

  it("fills environment fields later without overriding values or reordering keys", () => {
    const early = buildErrorReport(notice, { appVersion: "0.4.5", threadId: "thread-1" });
    const completed = completeErrorReport(early, {
      appVersion: "9.9.9",
      os: "macOS 15.1",
      arch: "aarch64",
    });
    expect(completed.app).toBe("0.4.5");
    expect(Object.keys(completed).slice(0, 5)).toEqual(["time", "app", "os", "arch", "thread"]);
  });

  it("builds a filesystem-safe file name", () => {
    expect(errorReportFileName(notice)).toBe("stabledge-error-2026-10-23T08-00-00-000Z.txt");
  });
});
