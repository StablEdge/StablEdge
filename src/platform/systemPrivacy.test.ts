import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("./invoke", () => ({ invokeCmd }));

import { grantWorkerPolicy } from "./pluginWorkers";
import { getSystemPrivacyStatus, onLocalModeGranted } from "./systemPrivacy";

describe("local-mode grant signal (macOS system privacy follow-up)", () => {
  beforeEach(() => invokeCmd.mockReset().mockResolvedValue(undefined));

  it("fires after unrestricted is granted", async () => {
    const listener = vi.fn();
    const off = onLocalModeGranted(listener);
    await grantWorkerPolicy("com.stabledge.pc-control", "main", "unrestricted", true);
    off();
    expect(listener).toHaveBeenCalledWith("com.stabledge.pc-control");
  });

  it("stays silent for revocation, other policies and failed grants", async () => {
    const listener = vi.fn();
    const off = onLocalModeGranted(listener);
    await grantWorkerPolicy("p", "main", "unrestricted", false);
    await grantWorkerPolicy("p", "main", "trusted", true);
    invokeCmd.mockRejectedValueOnce(new Error("denied"));
    await expect(grantWorkerPolicy("p", "main", "unrestricted", true)).rejects.toThrow();
    off();
    expect(listener).not.toHaveBeenCalled();
  });

  it("treats a failed status query as unsupported", async () => {
    invokeCmd.mockRejectedValueOnce(new Error("boom"));
    const status = await getSystemPrivacyStatus();
    expect(Object.keys(status).sort()).toEqual(
      [
        "accessibility",
        "screen_recording",
        "files",
        "automation",
        "full_disk_access",
        "icloud_drive",
        "photos",
        "calendar",
        "reminders",
        "contacts",
        "notes",
        "mail",
        "finder",
        "microphone",
      ].sort(),
    );
    expect(new Set(Object.values(status))).toEqual(new Set(["unsupported"]));
  });
});
