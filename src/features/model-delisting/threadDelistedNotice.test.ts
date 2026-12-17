import { beforeEach, describe, expect, it } from "vitest";
import { PERSIST_KEY } from "../../platform/storage";
import { NEW_THREAD_DRAFT_KEY } from "../chat/draft/constants";
import {
  delistedNoticeKey,
  reportDelistedThreadModels,
  THREAD_DELISTED_NOTICE_MAX_ENTRIES,
  threadIdOfNoticeKey,
  useThreadDelistedNoticeStore,
} from "./threadDelistedNotice";

const byThread = () => useThreadDelistedNoticeStore.getState().byThread;

beforeEach(() => {
  useThreadDelistedNoticeStore.setState({ byThread: {} });
});

describe("threadDelistedNotice（账号作用域持久化）", () => {
  it("persists only byThread under its own key", () => {
    const options = useThreadDelistedNoticeStore.persist.getOptions();
    expect(options.name).toBe(PERSIST_KEY.THREAD_DELISTED_NOTICE_V1);
    useThreadDelistedNoticeStore.getState().report({ t1: { from: "a", to: "b" } });
    expect(options.partialize?.(useThreadDelistedNoticeStore.getState())).toEqual({
      byThread: { t1: { from: "a", to: "b" } },
    });
  });

  it("dismiss removes only that thread", () => {
    const store = useThreadDelistedNoticeStore.getState();
    store.report({ t1: { from: "a", to: "b" }, t2: { from: "a", to: "" } });
    useThreadDelistedNoticeStore.getState().dismiss("t1");
    expect(byThread()).toEqual({ t2: { from: "a", to: "" } });
  });

  it("caps the number of entries, dropping the earliest reported", () => {
    const entries = Object.fromEntries(
      Array.from({ length: THREAD_DELISTED_NOTICE_MAX_ENTRIES + 2 }, (_, i) => [
        `t${i}`,
        { from: "a", to: "b" },
      ]),
    );
    useThreadDelistedNoticeStore.getState().report(entries);
    const keys = Object.keys(byThread());
    expect(keys).toHaveLength(THREAD_DELISTED_NOTICE_MAX_ENTRIES);
    expect(keys[0]).toBe("t2");
  });

  it("re-reported threads move to the end so they are kept longest", () => {
    const store = useThreadDelistedNoticeStore.getState();
    store.report({ t1: { from: "a", to: "b" }, t2: { from: "a", to: "b" } });
    useThreadDelistedNoticeStore.getState().report({ t1: { from: "b", to: "c" } });
    expect(Object.keys(byThread())).toEqual(["t2", "t1"]);
    expect(byThread().t1).toEqual({ from: "b", to: "c" });
  });
});

describe("reportDelistedThreadModels", () => {
  const models = [{ key: "next" }];

  it("reports the draft when the last-used default was delisted", () => {
    reportDelistedThreadModels({}, "gone", "next", models, [{ key: "gone" }]);
    expect(byThread()).toEqual({ [NEW_THREAD_DRAFT_KEY]: { from: "gone", to: "next" } });
  });

  it("reports a draft without landing only right after it disappeared", () => {
    reportDelistedThreadModels({}, "gone", "gone", models, [{ key: "next" }]);
    expect(byThread()).toEqual({});
    reportDelistedThreadModels({}, "gone", "gone", models, [{ key: "gone" }]);
    expect(byThread()).toEqual({ [NEW_THREAD_DRAFT_KEY]: { from: "gone", to: "" } });
  });

  it("does nothing while the default is still listed", () => {
    reportDelistedThreadModels({}, "next", "next", models);
    expect(byThread()).toEqual({});
  });
});

describe("notice keys", () => {
  it("maps drafts to the shared key and back to null", () => {
    expect(delistedNoticeKey(null)).toBe(NEW_THREAD_DRAFT_KEY);
    expect(delistedNoticeKey("t1")).toBe("t1");
    expect(threadIdOfNoticeKey(NEW_THREAD_DRAFT_KEY)).toBeNull();
    expect(threadIdOfNoticeKey("t1")).toBe("t1");
  });
});
