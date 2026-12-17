import { describe, expect, it, vi } from "vitest";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { describeFileTooLarge } from "./fsErrorMessage";

vi.mock("../../i18n/t", () => ({
  tNs: (ns: string, key: string, options?: Record<string, unknown>) =>
    `${ns}:${key}${options ? JSON.stringify(options) : ""}`,
}));

const MB = 1024 * 1024;

describe("describeFileTooLarge", () => {
  it("formats size and limit from error details", () => {
    const err = new CommandError({
      code: ERROR_CODE.FS_FILE_TOO_LARGE,
      message: "fs_read_text: file too large",
      retryable: false,
      details: { actualBytes: 20 * MB, limitBytes: 16 * MB },
    });
    expect(describeFileTooLarge(err)).toBe(
      'common:errors.fileTooLarge{"size":"20.0 MB","limit":"16.0 MB"}',
    );
  });

  it("falls back to a size-less message when details are missing", () => {
    const err = new CommandError({
      code: ERROR_CODE.FS_FILE_TOO_LARGE,
      message: "too large",
      retryable: false,
    });
    expect(describeFileTooLarge(err)).toBe("common:errors.fileTooLargeNoSize");
  });

  it("returns null for other errors", () => {
    const err = new CommandError({
      code: ERROR_CODE.FS_OP_FAILED,
      message: "x",
      retryable: false,
    });
    expect(describeFileTooLarge(err)).toBeNull();
    expect(describeFileTooLarge(new Error("plain"))).toBeNull();
  });
});
