// @vitest-environment jsdom
/**
 * 点了本模块的提醒（系统通知或应用内「查看」）：同目标的提示条条目拿掉，渠道待批准去远端控制页，
 * 企业通知打开消息面板定位到那一条；别的目标（对话、待办）由各自的监听处理，这里不动。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ remote: vi.fn(), panel: vi.fn() }));
vi.mock("../remote-control/remoteControlPageRequestStore", () => ({
  requestRemoteControlPage: nav.remote,
}));
vi.mock("../messages/panel-focus/messagePanelFocusStore", () => ({
  openMessagePanelAt: nav.panel,
}));
vi.mock("./notifyGroups", () => ({
  clearForegroundGroups: vi.fn(),
  clearGroup: vi.fn(),
  clearGroupsForTarget: vi.fn(),
  clearGroupsWithPrefix: vi.fn(),
}));

import { threadNotifyTarget } from "../../platform/notification";
import { COLLEAGUE_NOTIFY_EVENT } from "../collab/colleague-notify/notifyRules";
import { clearGroupsForTarget } from "./notifyGroups";
import { channelPeerTarget, noticeTarget, noticeTargetId } from "./osNotifyTargets";
import { useOsStripStore, type OsStripEntry } from "./osStripStore";
import { handleOsNotifyActivated } from "./useOsNotifyEffects";

function entry(key: string, target: OsStripEntry["target"]): OsStripEntry {
  return {
    key,
    kind: COLLEAGUE_NOTIFY_EVENT.NOTICE_ACTION,
    source: "",
    text: key,
    at: 1,
    target,
    stamp: key,
  };
}

describe("handleOsNotifyActivated", () => {
  beforeEach(() => {
    nav.remote.mockReset();
    nav.panel.mockReset();
    useOsStripStore.getState().reset();
  });

  it("企业通知：拿掉同目标的提示条条目，打开消息面板定位到这一条", () => {
    useOsStripStore.getState().put(entry("notice:n1", noticeTarget("n1")));
    useOsStripStore.getState().put(entry("notice:n2", noticeTarget("n2")));
    handleOsNotifyActivated(noticeTarget("n1"));
    expect(clearGroupsForTarget).toHaveBeenCalledWith(noticeTarget("n1"));
    expect(useOsStripStore.getState().entries.map((row) => row.key)).toEqual(["notice:n2"]);
    expect(nav.panel).toHaveBeenCalledWith({
      conversationId: noticeTargetId("n1"),
      notificationId: "n1",
    });
    expect(nav.remote).not.toHaveBeenCalled();
  });

  it("渠道待批准：去远端控制页", () => {
    handleOsNotifyActivated(channelPeerTarget("lark", "oc_1"));
    expect(nav.remote).toHaveBeenCalledWith(null);
    expect(nav.panel).not.toHaveBeenCalled();
  });

  it("对话目标只清提示条，不切页（对话由原有监听切过去）", () => {
    const target = threadNotifyTarget("t-1");
    useOsStripStore.getState().put(entry("thread-question:q1", target));
    handleOsNotifyActivated(target);
    expect(useOsStripStore.getState().entries).toHaveLength(0);
    expect(nav.remote).not.toHaveBeenCalled();
    expect(nav.panel).not.toHaveBeenCalled();
  });
});
