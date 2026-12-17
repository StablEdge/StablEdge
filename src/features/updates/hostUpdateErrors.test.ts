/**
 * Linux 应用内更新的错误码在界面上的处理：文案 key、是否丢了安装包、是否带包管理器原文、
 * 是否直接请用户手动安装。
 */
import { describe, expect, it } from "vitest";

import { UPDATE_LINUX_ERROR, UPDATE_STAGING_ERROR } from "../../platform/updateStagingErrorCodes";
import {
  carriesHelperDetail,
  discardsStagedPackage,
  HOST_UPDATE_ERROR_FALLBACK_KEY,
  hostErrorCode,
  hostUpdateErrorKey,
  isHostInstallUnavailable,
} from "./hostUpdateErrors";

const KEY_PREFIX = "updates.linux.error.";

describe("hostErrorCode", () => {
  it("reads a non-empty string code from a host error", () => {
    const code = UPDATE_LINUX_ERROR.UPDATE_LINUX_PKG_MANAGER_BUSY;
    expect(hostErrorCode({ code, message: "busy" })).toBe(code);
  });

  it("returns null for errors without a usable code", () => {
    expect(hostErrorCode(new Error("boom"))).toBeNull();
    expect(hostErrorCode("boom")).toBeNull();
    expect(hostErrorCode(null)).toBeNull();
    expect(hostErrorCode({ code: "" })).toBeNull();
    expect(hostErrorCode({ code: 20 })).toBeNull();
  });
});

describe("hostUpdateErrorKey", () => {
  it("maps every Linux install code to its own key", () => {
    const keys = Object.values(UPDATE_LINUX_ERROR).map((code) => hostUpdateErrorKey(code));
    for (const key of keys) {
      expect(key.startsWith(KEY_PREFIX)).toBe(true);
      expect(key).not.toBe(HOST_UPDATE_ERROR_FALLBACK_KEY);
    }
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("maps the helper-missing code to the unsupported-build text", () => {
    expect(hostUpdateErrorKey(UPDATE_LINUX_ERROR.UPDATE_LINUX_HELPER_MISSING)).toBe(
      "updates.linux.error.helperMissing",
    );
  });

  it("maps staging codes the host returns on Linux", () => {
    expect(hostUpdateErrorKey(UPDATE_STAGING_ERROR.UPDATE_STAGING_PACKAGE_UNSUPPORTED)).toBe(
      "updates.linux.error.unsupported",
    );
    expect(hostUpdateErrorKey(UPDATE_STAGING_ERROR.UPDATE_STAGING_DOWNLOAD_FAILED)).toBe(
      "updates.linux.error.download",
    );
  });

  it("falls back for unknown or missing codes", () => {
    expect(hostUpdateErrorKey("SOMETHING_ELSE")).toBe(HOST_UPDATE_ERROR_FALLBACK_KEY);
    expect(hostUpdateErrorKey(null)).toBe(HOST_UPDATE_ERROR_FALLBACK_KEY);
  });
});

describe("discardsStagedPackage", () => {
  it("is true only when the host deleted or lost the package", () => {
    expect(discardsStagedPackage(UPDATE_LINUX_ERROR.UPDATE_LINUX_BAD_SIGNATURE)).toBe(true);
    expect(discardsStagedPackage(UPDATE_LINUX_ERROR.UPDATE_LINUX_BAD_PACKAGE)).toBe(true);
    expect(discardsStagedPackage(UPDATE_LINUX_ERROR.UPDATE_LINUX_NOT_NEWER)).toBe(true);
    expect(discardsStagedPackage(UPDATE_STAGING_ERROR.UPDATE_STAGED_NOT_FOUND)).toBe(true);
  });

  it("keeps the package for retryable failures", () => {
    expect(discardsStagedPackage(UPDATE_LINUX_ERROR.UPDATE_LINUX_PKG_MANAGER_BUSY)).toBe(false);
    expect(discardsStagedPackage(UPDATE_LINUX_ERROR.UPDATE_LINUX_AUTH_CANCELLED)).toBe(false);
    expect(discardsStagedPackage(UPDATE_LINUX_ERROR.UPDATE_LINUX_INSTALL_FAILED)).toBe(false);
    expect(discardsStagedPackage(null)).toBe(false);
  });
});

describe("carriesHelperDetail", () => {
  it("shows package manager output only for install failures", () => {
    expect(carriesHelperDetail(UPDATE_LINUX_ERROR.UPDATE_LINUX_INSTALL_FAILED)).toBe(true);
    expect(carriesHelperDetail(UPDATE_LINUX_ERROR.UPDATE_LINUX_INSTALL_INCOMPLETE)).toBe(true);
    expect(carriesHelperDetail(UPDATE_LINUX_ERROR.UPDATE_LINUX_AUTH_FAILED)).toBe(false);
    expect(carriesHelperDetail(null)).toBe(false);
  });
});

describe("isHostInstallUnavailable", () => {
  it("is true when this build or machine cannot install in the app", () => {
    expect(isHostInstallUnavailable({ code: UPDATE_LINUX_ERROR.UPDATE_LINUX_HELPER_MISSING })).toBe(
      true,
    );
    expect(
      isHostInstallUnavailable({
        code: UPDATE_STAGING_ERROR.UPDATE_STAGING_PACKAGE_UNSUPPORTED,
      }),
    ).toBe(true);
  });

  it("is false for transient failures and non-host errors", () => {
    expect(
      isHostInstallUnavailable({ code: UPDATE_STAGING_ERROR.UPDATE_STAGING_DOWNLOAD_FAILED }),
    ).toBe(false);
    expect(isHostInstallUnavailable(new Error("offline"))).toBe(false);
  });
});
