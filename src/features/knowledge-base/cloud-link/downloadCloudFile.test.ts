import { beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ invoke: vi.fn(), pickSave: vi.fn(), upsert: vi.fn() }));

vi.mock("../../../platform/invoke", async () => {
  const actual = await vi.importActual<typeof import("../../../platform/invoke")>(
    "../../../platform/invoke",
  );
  return { ...actual, invokeCmd: host.invoke };
});
vi.mock("../../../platform/dialog", () => ({ pickSaveFilePath: host.pickSave }));
vi.mock("../../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../system-reminders", () => ({
  useSystemReminderStore: { getState: () => ({ upsert: host.upsert }) },
}));
vi.mock("../../open-with/openWith", () => ({ revealPath: vi.fn() }));
vi.mock("../../../i18n", () => ({
  i18n: { t: (key: string) => key, exists: (key: string) => key.endsWith("TOO_LARGE") },
}));

import { CMD } from "../../../platform/commands";
import { ERROR_CODE } from "../../../platform/errorCodes";
import { CommandError } from "../../../platform/invoke";
import { downloadCloudFile } from "./downloadCloudFile";

const FILE = { uuid: "0123456789abcdef0123456789abcdef", name: "报告.pdf" };
const RESULT = { path: "C:/Users/u/Downloads/报告.pdf", fileName: "报告.pdf", sizeBytes: 3 };

function commandError(code: string): CommandError {
  return new CommandError({ code, message: code, retryable: false });
}

beforeEach(() => {
  host.invoke.mockReset();
  host.pickSave.mockReset();
  host.upsert.mockReset();
});

describe("downloadCloudFile", () => {
  it("下载：不弹对话框，destPath 为 null 交给宿主存到下载目录", async () => {
    host.invoke.mockResolvedValue(RESULT);
    await expect(downloadCloudFile(FILE, "download")).resolves.toBe(RESULT.path);
    expect(host.pickSave).not.toHaveBeenCalled();
    expect(host.invoke).toHaveBeenCalledWith(
      CMD.CLOUD_DRIVE_DOWNLOAD,
      expect.objectContaining({ objectUuid: FILE.uuid, destPath: null }),
    );
    expect(host.upsert).toHaveBeenCalledWith(expect.objectContaining({ tone: "info" }));
  });

  it("另存为：把用户选的路径交给宿主", async () => {
    host.pickSave.mockResolvedValue("D:/out/a.pdf");
    host.invoke.mockResolvedValue(RESULT);
    await downloadCloudFile(FILE, "saveAs");
    expect(host.pickSave).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: FILE.name }));
    expect(host.invoke).toHaveBeenCalledWith(
      CMD.CLOUD_DRIVE_DOWNLOAD,
      expect.objectContaining({ destPath: "D:/out/a.pdf" }),
    );
  });

  it("另存为对话框取消：不调用宿主", async () => {
    host.pickSave.mockResolvedValue(null);
    await expect(downloadCloudFile(FILE, "saveAs")).resolves.toBeNull();
    expect(host.invoke).not.toHaveBeenCalled();
  });

  it("下载中取消：不提示", async () => {
    host.invoke.mockRejectedValue(commandError(ERROR_CODE.CLOUD_DRIVE_CANCELLED));
    await expect(downloadCloudFile(FILE, "download")).resolves.toBeNull();
    expect(host.upsert).not.toHaveBeenCalled();
  });

  it("失败按错误码给文案，未登记的错误码用通用文案", async () => {
    host.invoke.mockRejectedValueOnce(commandError(ERROR_CODE.CLOUD_DRIVE_TOO_LARGE));
    await downloadCloudFile(FILE, "download");
    expect(host.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({
        tone: "warning",
        message: "cloud.download.error.CLOUD_DRIVE_TOO_LARGE",
      }),
    );
    host.invoke.mockRejectedValueOnce(commandError(ERROR_CODE.CLOUD_DRIVE_REDIRECT_BLOCKED));
    await downloadCloudFile(FILE, "download");
    expect(host.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: "cloud.download.error.generic" }),
    );
  });
});
