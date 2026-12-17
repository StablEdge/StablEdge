import { describe, expect, it } from "vitest";
import type { AppVersionInfo } from "../../../api/appInfo";
import { toErrorReportAppContext } from "./errorReportContext";

describe("toErrorReportAppContext", () => {
  it("maps host version info to report fields and joins OS name with version", () => {
    const info: AppVersionInfo = {
      version: "0.4.5",
      build_unix: 0,
      platform: "windows-x86_64",
      product_name: "StablEdge",
      channel: "release",
      os_name: "Windows 11",
      os_version: "10.0.22631",
      arch: "x86_64",
      bundle_type: "nsis",
    };
    expect(toErrorReportAppContext(info)).toEqual({
      appVersion: "0.4.5",
      platform: "windows-x86_64",
      product: "StablEdge",
      channel: "release",
      os: "Windows 11 10.0.22631",
      arch: "x86_64",
    });
  });

  it("leaves fields an older host does not send empty", () => {
    const legacy = { version: "0.4.4", build_unix: 0, platform: "macos-aarch64" };
    const context = toErrorReportAppContext(legacy as unknown as AppVersionInfo);
    expect(context).toEqual({
      appVersion: "0.4.4",
      platform: "macos-aarch64",
      product: undefined,
      channel: undefined,
      os: undefined,
      arch: undefined,
    });
  });
});
