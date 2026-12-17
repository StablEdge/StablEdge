import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { CLOUD_HOST_ACTION, type CloudDownloadPlan, type CloudOpenFile } from "./cloudOpen";

const invokeCmd = vi.hoisted(() => vi.fn());
const runOpenAction = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const progress = vi.hoisted(() => ({
  emit: null as null | ((payload: unknown) => void),
}));

vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: (_event: string, handler: (event: { payload: unknown }) => void) => {
    progress.emit = (payload) => handler({ payload });
    return Promise.resolve(() => {
      progress.emit = null;
    });
  },
}));
vi.mock("./openWith", () => ({ runOpenAction }));

import {
  PREF_KEY_CLOUD_OPEN_SKIP_NOTICE,
  cancelCloudOpen,
  confirmCloudOpen,
  startCloudOpen,
  useCloudOpenStore,
} from "./cloudOpenStore";

const FILE: CloudOpenFile = { uuid: "u1", name: "a.docx", mime_type: null, size_bytes: 100 };
const SYSTEM_PLAN: CloudDownloadPlan = { kind: "download", hostAction: CLOUD_HOST_ACTION.SYSTEM };
const LOCAL_PATH = "C:/cache/cloud-open/u1/a.docx";

function commandError(code: string) {
  return new CommandError({ code, message: code, retryable: false });
}

const job = () => useCloudOpenStore.getState().job;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invokeCmd.mockReset().mockResolvedValue({ path: LOCAL_PATH, reused: false });
  runOpenAction.mockClear();
  useUiPreferences.setState({ values: {} });
  useCloudOpenStore.setState({ job: null });
});

describe("cloud open flow", () => {
  it("asks first, remembers \"don't ask again\" and downloads with the plan's action", async () => {
    startCloudOpen(FILE, SYSTEM_PLAN);
    expect(job()?.phase).toBe("confirm");
    expect(invokeCmd).not.toHaveBeenCalled();
    confirmCloudOpen(true);
    await flush();
    expect(invokeCmd).toHaveBeenCalledWith(CMD.CLOUD_OPEN_CACHED, {
      objectUuid: "u1",
      requestId: expect.any(String),
      action: "system",
    });
    expect(job()).toBeNull();
    expect(useUiPreferences.getState().values[PREF_KEY_CLOUD_OPEN_SKIP_NOTICE]).toBe("true");
    startCloudOpen(FILE, SYSTEM_PLAN);
    expect(job()?.phase).toBe("downloading");
  });

  it("tracks progress of its own request only", async () => {
    let finish: (value: unknown) => void = () => {};
    invokeCmd.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    startCloudOpen(FILE, SYSTEM_PLAN);
    confirmCloudOpen(false);
    await flush();
    const requestId = job()?.requestId;
    progress.emit?.({ requestId: "other", receivedBytes: 99, totalBytes: 100 });
    expect(job()?.receivedBytes).toBe(0);
    progress.emit?.({ requestId, receivedBytes: 40, totalBytes: 100 });
    expect(job()?.receivedBytes).toBe(40);
    finish({ path: LOCAL_PATH, reused: false });
    await flush();
    expect(job()).toBeNull();
  });

  it("hands the downloaded copy to an external editor", async () => {
    useUiPreferences.setState({ values: { [PREF_KEY_CLOUD_OPEN_SKIP_NOTICE]: "true" } });
    const after = { kind: "external", editorId: "excel" } as const;
    startCloudOpen(FILE, { kind: "download", hostAction: CLOUD_HOST_ACTION.NONE, after });
    await flush();
    expect(invokeCmd).toHaveBeenCalledWith(
      CMD.CLOUD_OPEN_CACHED,
      expect.objectContaining({ action: "none" }),
    );
    expect(runOpenAction).toHaveBeenCalledWith(LOCAL_PATH, after);
  });

  it("cancels through the host and closes once the host reports cancellation", async () => {
    let fail: (error: unknown) => void = () => {};
    invokeCmd.mockImplementation((cmd: string) =>
      cmd === CMD.CLOUD_OPEN_CANCEL
        ? Promise.resolve(true)
        : new Promise((_resolve, reject) => (fail = reject)),
    );
    startCloudOpen(FILE, SYSTEM_PLAN);
    confirmCloudOpen(false);
    await flush();
    const requestId = job()?.requestId;
    cancelCloudOpen();
    expect(invokeCmd).toHaveBeenCalledWith(CMD.CLOUD_OPEN_CANCEL, { requestId });
    fail(commandError(ERROR_CODE.CLOUD_OPEN_CANCELLED));
    await flush();
    expect(job()).toBeNull();
  });

  it("falls back to the system app when the chosen app's token is rejected", async () => {
    invokeCmd
      .mockRejectedValueOnce(commandError(ERROR_CODE.FS_OPEN_HANDLER_UNAVAILABLE))
      .mockResolvedValueOnce({ path: LOCAL_PATH, reused: true });
    startCloudOpen(FILE, { kind: "download", hostAction: "handler:forged" });
    confirmCloudOpen(false);
    await flush();
    await flush();
    const actions = invokeCmd.mock.calls.map(([, args]) => (args as { action: string }).action);
    expect(actions).toEqual(["handler:forged", "system"]);
    expect(job()).toBeNull();
  });

  it("shows a readable error for oversized files", async () => {
    invokeCmd.mockRejectedValue(commandError(ERROR_CODE.CLOUD_OPEN_TOO_LARGE));
    startCloudOpen(FILE, SYSTEM_PLAN);
    confirmCloudOpen(false);
    await flush();
    expect(job()?.phase).toBe("failed");
    expect(job()?.error).toContain("200 MB");
    cancelCloudOpen();
    expect(job()).toBeNull();
  });
});
