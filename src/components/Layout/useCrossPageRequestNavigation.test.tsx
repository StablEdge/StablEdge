import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  requestRemoteControlPage,
  useRemoteControlPageRequestStore,
} from "../../features/remote-control/remoteControlPageRequestStore";
import {
  requestScheduleCenter,
  useScheduleCenterRequestStore,
} from "../../features/thread-schedule/titlebar/scheduleCenterRequest";
import { requestChatPage, useChatPageRequestStore } from "../../stores/chatPageRequestStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PREF_KEY_EDITOR_PANEL_HIDDEN } from "./layoutPrefs";
import { useCrossPageRequestNavigation } from "./useCrossPageRequestNavigation";

beforeEach(() => {
  useChatPageRequestStore.setState({ seq: 0, showEditor: false });
});

describe("回到对话页的请求", () => {
  it("没有请求时不切页；每次请求都切回对话页，要显示编辑区时打开编辑区", () => {
    const setActiveTab = vi.fn();
    const setPref = vi.spyOn(useUiPreferences.getState(), "set");
    renderHook(() => useCrossPageRequestNavigation(setActiveTab));
    expect(setActiveTab).not.toHaveBeenCalled();

    act(() => requestChatPage(false));
    expect(setActiveTab).toHaveBeenLastCalledWith("chat");
    expect(setPref).not.toHaveBeenCalledWith(PREF_KEY_EDITOR_PANEL_HIDDEN, "0");

    act(() => requestChatPage(true));
    expect(setActiveTab).toHaveBeenCalledTimes(2);
    expect(setPref).toHaveBeenCalledWith(PREF_KEY_EDITOR_PANEL_HIDDEN, "0");
    setPref.mockRestore();
  });
});

describe("打开远端控制的请求", () => {
  it("切到一级页「远端控制」，要打开的账号留给页面取走", () => {
    useRemoteControlPageRequestStore.setState({ seq: 0, accountId: null });
    const setActiveTab = vi.fn();
    renderHook(() => useCrossPageRequestNavigation(setActiveTab));
    act(() => requestRemoteControlPage("bot-1"));
    expect(setActiveTab).toHaveBeenLastCalledWith("remote-control");
    expect(useRemoteControlPageRequestStore.getState().take()).toBe("bot-1");
    expect(useRemoteControlPageRequestStore.getState().take()).toBeNull();
  });
});

describe("消息中心「查看全部定时」→ 任务中心", () => {
  it("切到任务中心，切子页的请求留给任务中心取走", () => {
    useScheduleCenterRequestStore.setState({ seq: 0, pending: false });
    useRemoteControlPageRequestStore.setState({ seq: 0, accountId: null });
    const setActiveTab = vi.fn();
    renderHook(() => useCrossPageRequestNavigation(setActiveTab));
    expect(setActiveTab).not.toHaveBeenCalled();
    act(() => requestScheduleCenter());
    expect(setActiveTab).toHaveBeenLastCalledWith("task");
    expect(useScheduleCenterRequestStore.getState().pending).toBe(true);
  });
});
