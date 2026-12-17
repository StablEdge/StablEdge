// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
}));

vi.mock("./invoke", () => ({
  invokeCmd: mocks.invokeCmd,
}));

import {
  DESKTOP_NOTIFY_KIND,
  NOTIFY_OUTCOME,
  retractDesktopNotification,
  setLocalWatchingCheck,
  sendBackgroundNotification,
  sendUnlessWatching,
  sendDesktopNotification,
  sendDesktopNotificationOutcome,
  threadNotifyTarget,
} from "./notification";

describe("desktop notifications", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.invokeCmd.mockResolvedValue(true);
  });

  it("leaves the foreground decision to the host, which knows the owning window", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);

    sendBackgroundNotification("title", "body", threadNotifyTarget("thread-1"), {
      kind: DESKTOP_NOTIFY_KIND.INFO,
      dedupeKey: "stream-done:s1",
    });

    await vi.waitFor(() =>
      expect(mocks.invokeCmd).toHaveBeenCalledWith("desktop_notify", {
        request: {
          title: "title",
          body: "body",
          target: { kind: "thread", thread_id: "thread-1" },
          dedupeKey: "stream-done:s1",
          backgroundOnly: true,
          kind: "info",
          tag: null,
          viewLabel: null,
          dismissLabel: null,
          topic: null,
        },
      }),
    );
  });

  it("forwards the click target and dedupe key", async () => {
    await sendDesktopNotification("t", "b", threadNotifyTarget("thread-1"), {
      kind: DESKTOP_NOTIFY_KIND.INFO,
      dedupeKey: "artifact:a1",
    });

    expect(mocks.invokeCmd).toHaveBeenCalledWith("desktop_notify", {
      request: {
        title: "t",
        body: "b",
        target: { kind: "thread", thread_id: "thread-1" },
        dedupeKey: "artifact:a1",
        backgroundOnly: false,
        kind: "info",
        tag: null,
        viewLabel: null,
        dismissLabel: null,
        topic: null,
      },
    });
  });

  it("forwards kind, tag and button labels for cards awaiting the user", async () => {
    await sendDesktopNotification("t", "b", threadNotifyTarget("thread-1"), {
      kind: DESKTOP_NOTIFY_KIND.ACTION_REQUIRED,
      dedupeKey: "thread-1:approval:a1",
      tag: "approval:a1",
      viewLabel: "查看",
      dismissLabel: "关闭",
    });

    expect(mocks.invokeCmd).toHaveBeenCalledWith(
      "desktop_notify",
      expect.objectContaining({
        request: expect.objectContaining({
          kind: "action_required",
          tag: "approval:a1",
          viewLabel: "查看",
          dismissLabel: "关闭",
        }),
      }),
    );
  });

  it("degrades to false when the host cannot show the notification", async () => {
    mocks.invokeCmd.mockRejectedValueOnce(new Error("no toast"));
    await expect(
      sendDesktopNotification("t", "b", undefined, { kind: DESKTOP_NOTIFY_KIND.INFO }),
    ).resolves.toBe(false);
  });

  it("forwards the topic that picks the settings switch", async () => {
    await sendDesktopNotification("t", "b", undefined, {
      kind: DESKTOP_NOTIFY_KIND.INFO,
      topic: "todo",
    });

    expect(mocks.invokeCmd).toHaveBeenCalledWith(
      "desktop_notify",
      expect.objectContaining({ request: expect.objectContaining({ topic: "todo" }) }),
    );
  });
});

describe("sendDesktopNotificationOutcome", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["foreground", NOTIFY_OUTCOME.FOREGROUND],
    ["shown_quiet", NOTIFY_OUTCOME.SHOWN_QUIET],
    ["dropped", NOTIFY_OUTCOME.DROPPED],
    // R8 之前的宿主返回 bool。
    [true, NOTIFY_OUTCOME.SHOWN],
    [false, NOTIFY_OUTCOME.FAILED],
    ["something-new", NOTIFY_OUTCOME.FAILED],
  ])("maps the host answer %j to %s", async (raw, expected) => {
    mocks.invokeCmd.mockResolvedValueOnce(raw);
    await expect(
      sendDesktopNotificationOutcome("t", "b", undefined, { kind: DESKTOP_NOTIFY_KIND.INFO }),
    ).resolves.toBe(expected);
  });

  it("records a failed call as failed, and the boolean wrapper still says true for dropped", async () => {
    mocks.invokeCmd.mockRejectedValueOnce(new Error("boom"));
    await expect(
      sendDesktopNotificationOutcome("t", "b", undefined, { kind: DESKTOP_NOTIFY_KIND.INFO }),
    ).resolves.toBe(NOTIFY_OUTCOME.FAILED);
    mocks.invokeCmd.mockResolvedValueOnce("dropped");
    await expect(
      sendDesktopNotification("t", "b", undefined, { kind: DESKTOP_NOTIFY_KIND.INFO }),
    ).resolves.toBe(true);
  });
});

describe("retractDesktopNotification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.invokeCmd.mockResolvedValue(true);
  });

  it("sends the same tag and target the notification was shown with", async () => {
    await expect(
      retractDesktopNotification("question:q1", threadNotifyTarget("thread-1")),
    ).resolves.toBe(true);

    expect(mocks.invokeCmd).toHaveBeenCalledWith("desktop_notify_retract", {
      request: { tag: "question:q1", target: { kind: "thread", thread_id: "thread-1" } },
    });
  });

  it("skips the host call for an empty tag", async () => {
    await expect(retractDesktopNotification("", undefined)).resolves.toBe(false);
    expect(mocks.invokeCmd).not.toHaveBeenCalled();
  });

  it("degrades to false when the host call fails", async () => {
    mocks.invokeCmd.mockRejectedValueOnce(new Error("not found"));
    await expect(retractDesktopNotification("plan:t:1", undefined)).resolves.toBe(false);
  });
});

describe("notify unless watching (乙, 12-09)", () => {
  const options = { kind: DESKTOP_NOTIFY_KIND.INFO, dedupeKey: "stream-done:s2" };
  const target = threadNotifyTarget("thread-2");

  function requests(): Array<{ backgroundOnly: boolean; dedupeKey: string | null }> {
    return mocks.invokeCmd.mock.calls.map(
      ([, args]) =>
        (args as { request: { backgroundOnly: boolean; dedupeKey: string | null } }).request,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("re-sends a `foreground` notification as a normal one under a fresh dedupe key", async () => {
    mocks.invokeCmd
      .mockResolvedValueOnce(NOTIFY_OUTCOME.FOREGROUND)
      .mockResolvedValueOnce(NOTIFY_OUTCOME.SHOWN);
    await expect(sendUnlessWatching("done", "body", target, options)).resolves.toBe(
      NOTIFY_OUTCOME.SHOWN,
    );
    expect(requests()).toEqual([
      expect.objectContaining({ backgroundOnly: true, dedupeKey: "stream-done:s2" }),
      expect.objectContaining({ backgroundOnly: false, dedupeKey: "stream-done:s2:fg" }),
    ]);
  });

  it("sends once for shown / watching / dropped / duplicate", async () => {
    for (const outcome of [
      NOTIFY_OUTCOME.SHOWN,
      NOTIFY_OUTCOME.WATCHING,
      NOTIFY_OUTCOME.DROPPED,
      NOTIFY_OUTCOME.DUPLICATE,
    ]) {
      mocks.invokeCmd.mockResolvedValueOnce(outcome);
      await expect(sendUnlessWatching("t", "b", target, options)).resolves.toBe(outcome);
    }
    expect(requests().every((request) => request.backgroundOnly)).toBe(true);
    expect(mocks.invokeCmd).toHaveBeenCalledTimes(4);
  });

  it("skips when this window is watching the thread, before or after the host answers", async () => {
    let watching = true;
    const off = setLocalWatchingCheck((threadId) => watching && threadId === "thread-2");
    await expect(sendUnlessWatching("t", "b", target, options)).resolves.toBe(
      NOTIFY_OUTCOME.WATCHING,
    );
    expect(mocks.invokeCmd).not.toHaveBeenCalled();

    watching = false;
    mocks.invokeCmd.mockImplementationOnce(() => {
      watching = true; // 刚切过去：宿主还按旧列表回 foreground
      return Promise.resolve(NOTIFY_OUTCOME.FOREGROUND);
    });
    await expect(sendUnlessWatching("t", "b", target, options)).resolves.toBe(
      NOTIFY_OUTCOME.WATCHING,
    );
    expect(mocks.invokeCmd).toHaveBeenCalledTimes(1);
    off();
  });

  it("fires and forgets through sendBackgroundNotification", async () => {
    mocks.invokeCmd
      .mockResolvedValueOnce(NOTIFY_OUTCOME.FOREGROUND)
      .mockResolvedValueOnce(NOTIFY_OUTCOME.SHOWN);
    sendBackgroundNotification("t", "b", target, options);
    await vi.waitFor(() => expect(mocks.invokeCmd).toHaveBeenCalledTimes(2));
  });
});
