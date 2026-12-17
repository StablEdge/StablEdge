import { beforeEach, describe, expect, it, vi } from "vitest";

const chat = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
vi.mock("../../stores/chatStore", () => ({
  useChatStore: { getState: () => chat.state, subscribe: () => () => undefined },
}));
vi.mock("../../stores/modelStore", () => ({
  useModelStore: {
    getState: () => ({ models: [], selectedModelKey: "m", modelByThread: {}, effortByModel: {} }),
    subscribe: () => () => undefined,
  },
  resolveThreadModelKey: () => "m",
  resolveThreadThinking: () => true,
  resolveModelEffort: () => null,
}));
vi.mock("../../stores/workspaceStore", () => ({
  useWorkspaceStore: { getState: () => ({ state: { workspaces: [] } }), subscribe: () => () => {} },
}));
vi.mock("../../platform/windowIdentity", () => ({ isMainWindow: () => true }));
vi.mock("../../api/mobile", () => ({
  pushToMobile: async () => 1,
  ackMobile: async () => true,
  getMobileStatus: async () => ({ devices: [] }),
  getMobilePushKeyStatus: async () => ({}),
}));
type HostHandler = (event: { payload: unknown }) => void;
const hostListeners = vi.hoisted(() => new Map<string, HostHandler>());
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: async (name: string, handler: HostHandler) => {
    hostListeners.set(name, handler);
    return () => hostListeners.delete(name);
  },
}));
const log = vi.hoisted(() => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock("../../platform/log", () => ({ logger: log }));

import { EVENT } from "../../platform/events";
import { INBOUND_LOG } from "./bridgeAck";
import { installMobileBridge, resetMobileBridgeForTest } from "./mobileBridge";

const SECRET = "secret-payload-text";
const DEVICE = "device-secret-id";

beforeEach(() => {
  resetMobileBridgeForTest();
  log.info.mockClear();
  chat.state = {
    threads: [{ id: "t1", title: "t1", createdAt: 0, updatedAt: 1 }],
    segmentsByThread: { t1: [] },
    renderPagesByThread: {},
    streamingByThread: { t1: true },
    modeTransitioningByThread: {},
    statusTextByThread: {},
    errorNoticeByThread: {},
    fileOutputsByThread: {},
    modeByThread: {},
  };
});

describe("inbound frame log", () => {
  it("logs only the frame type and the ack code, never the payload", async () => {
    const uninstall = installMobileBridge();
    await vi.waitFor(() => expect(hostListeners.has(EVENT.HOST.MOBILE_INBOUND)).toBe(true));
    log.info.mockClear();
    hostListeners.get(EVENT.HOST.MOBILE_INBOUND)?.({
      payload: {
        device_id: DEVICE,
        frame_id: "f-log",
        type: "message.send",
        body: { client_msg_id: "c-log", conversation_id: "t1", text: SECRET },
      },
    });
    await vi.waitFor(() => expect(log.info).toHaveBeenCalledTimes(1));
    expect(log.info).toHaveBeenCalledWith(INBOUND_LOG.PREFIX, {
      [INBOUND_LOG.TYPE_FIELD]: "message.send",
      [INBOUND_LOG.ACK_FIELD]: INBOUND_LOG.ACK_QUEUED,
    });
    const logged = JSON.stringify(log.info.mock.calls);
    expect(logged).not.toContain(SECRET);
    expect(logged).not.toContain(DEVICE);
    uninstall();
  });

  it("logs a refusal code, never queued, for edits while answering", async () => {
    const uninstall = installMobileBridge();
    await vi.waitFor(() => expect(hostListeners.has(EVENT.HOST.MOBILE_INBOUND)).toBe(true));
    log.info.mockClear();
    hostListeners.get(EVENT.HOST.MOBILE_INBOUND)?.({
      payload: {
        device_id: DEVICE,
        frame_id: "f-edit",
        type: "message.edit",
        body: { conversation_id: "t1", message_id: "u1", text: SECRET },
      },
    });
    await vi.waitFor(() => expect(log.info).toHaveBeenCalledTimes(1));
    const entry = log.info.mock.calls[0][1] as Record<string, string>;
    expect(entry[INBOUND_LOG.TYPE_FIELD]).toBe("message.edit");
    expect([INBOUND_LOG.ACK_OK, INBOUND_LOG.ACK_QUEUED]).not.toContain(
      entry[INBOUND_LOG.ACK_FIELD],
    );
    expect(JSON.stringify(log.info.mock.calls)).not.toContain(SECRET);
    uninstall();
  });
});
