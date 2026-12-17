import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmdMock = vi.hoisted(() => vi.fn());
const warnMock = vi.hoisted(() => vi.fn());

vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmdMock(...args),
}));
vi.mock("../../../platform/accountScope", () => ({
  requireAccountScopeToken: () => "scope-token",
}));
vi.mock("../../../platform/log", () => ({ logger: { warn: warnMock } }));

import { CommandError } from "../../../platform/invoke";
import { HTML_ANNOTATION_ERROR } from "../../../platform/htmlAnnotationErrorCodes";
import { HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES } from "../../../generated/htmlAnnotationProtocol";
import { captureAnnotationShot } from "./captureShot";
import { HTML_ANNOTATION_SHOT_QUALITIES } from "./constants";
import { ShotTooLargeError } from "./shotBudget";

const REGION = { x: 10.4, y: 20.6, width: 100, height: 50 };

function commandError(code: string) {
  return new CommandError({ code, message: code, retryable: false });
}

describe("captureAnnotationShot", () => {
  beforeEach(() => {
    invokeCmdMock.mockReset();
    warnMock.mockReset();
    vi.stubGlobal("window", { innerWidth: 1280 });
  });

  it("截图成功时返回附件路径，并按视口 CSS 像素取整传参", async () => {
    invokeCmdMock.mockResolvedValue({ stored_path: "t1/in/html-annot-1.jpg" });
    await expect(captureAnnotationShot("t1", REGION, 0)).resolves.toBe("t1/in/html-annot-1.jpg");
    expect(invokeCmdMock).toHaveBeenCalledWith("html_annotation_capture", {
      request: {
        threadId: "t1",
        x: 10,
        y: 21,
        width: 100,
        height: 50,
        viewportWidth: 1280,
        quality: HTML_ANNOTATION_SHOT_QUALITIES[0],
      },
      scopeToken: "scope-token",
    });
  });

  it("TOO_LARGE 时降一档质量重试一次", async () => {
    invokeCmdMock
      .mockRejectedValueOnce(commandError(HTML_ANNOTATION_ERROR.HTML_ANNOTATION_CAPTURE_TOO_LARGE))
      .mockResolvedValueOnce({ stored_path: "t1/in/small.jpg" });
    await expect(captureAnnotationShot("t1", REGION, 0)).resolves.toBe("t1/in/small.jpg");
    expect(invokeCmdMock).toHaveBeenCalledTimes(2);
    expect(invokeCmdMock.mock.calls[1][1].request.quality).toBe(HTML_ANNOTATION_SHOT_QUALITIES[1]);
  });

  it("降质量后仍 TOO_LARGE 就放弃截图，并以 ShotTooLargeError 告知调用方", async () => {
    invokeCmdMock.mockRejectedValue(
      commandError(HTML_ANNOTATION_ERROR.HTML_ANNOTATION_CAPTURE_TOO_LARGE),
    );
    await expect(captureAnnotationShot("t1", REGION, 0)).rejects.toBeInstanceOf(ShotTooLargeError);
    expect(invokeCmdMock).toHaveBeenCalledTimes(HTML_ANNOTATION_SHOT_QUALITIES.length);
  });

  it("UNSUPPORTED 静默跳过，不记日志", async () => {
    invokeCmdMock.mockRejectedValue(
      commandError(HTML_ANNOTATION_ERROR.HTML_ANNOTATION_CAPTURE_UNSUPPORTED),
    );
    await expect(captureAnnotationShot("t1", REGION, 0)).resolves.toBeNull();
    expect(invokeCmdMock).toHaveBeenCalledTimes(1);
    expect(warnMock).not.toHaveBeenCalled();
  });

  it("其他错误记 warn 后放弃，不重试", async () => {
    invokeCmdMock.mockRejectedValue(
      commandError(HTML_ANNOTATION_ERROR.HTML_ANNOTATION_CAPTURE_FAILED),
    );
    await expect(captureAnnotationShot("t1", REGION, 0)).resolves.toBeNull();
    expect(invokeCmdMock).toHaveBeenCalledTimes(1);
    expect(warnMock).toHaveBeenCalledTimes(1);
  });

  it("本条消息截图字节已达上限或区域为空时不调用宿主", async () => {
    await expect(
      captureAnnotationShot("t1", REGION, HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES),
    ).resolves.toBeNull();
    await expect(captureAnnotationShot("t1", { ...REGION, width: 0 }, 0)).resolves.toBeNull();
    expect(invokeCmdMock).not.toHaveBeenCalled();
  });
});
