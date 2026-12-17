import { describe, expect, it, vi } from "vitest";
import type { TFunction } from "i18next";
import { DELIVERY_NOTICE_DISMISS_MS, deliveryNoticeReminder } from "./useChannelDeliveryNotice";

/** 只认登记过的 key，其余走 `defaultValue`：等价于"这个码还没写文案"。 */
const KNOWN = new Set([
  "channel.providerName.qq",
  "channel.deliveryNotice.title",
  "channel.deliveryNotice.CHANNEL_REPLY_WINDOW_EXPIRED",
  "channel.deliveryNotice.fallback",
  "channel.deliveryNotice.openThread",
]);
const t = ((key: string, options?: { defaultValue?: string }) =>
  KNOWN.has(key) ? key : (options?.defaultValue ?? key)) as unknown as TFunction;

const notice = {
  provider: "qq",
  account_id: "app-1",
  peer: "a1b2c3d4e5f6",
  error_code: "CHANNEL_REPLY_WINDOW_EXPIRED",
};

describe("deliveryNoticeReminder", () => {
  it("offers to open the conversation when the host knows it", () => {
    const openThread = vi.fn();
    const reminder = deliveryNoticeReminder(
      { ...notice, thread_id: "channel-qq-abc" },
      t,
      openThread,
    );
    expect(reminder.tone).toBe("warning");
    expect(reminder.autoDismissMs).toBe(DELIVERY_NOTICE_DISMISS_MS);
    expect(reminder.message).toContain("channel.deliveryNotice.CHANNEL_REPLY_WINDOW_EXPIRED");
    expect(reminder.message).toContain("channel.deliveryNotice.openThread");
    void reminder.action?.();
    expect(openThread).toHaveBeenCalledWith("channel-qq-abc");
  });

  it("has no action without a thread and falls back for unknown codes", () => {
    const reminder = deliveryNoticeReminder(
      { ...notice, error_code: "CHANNEL_REPLY_SOMETHING_NEW" },
      t,
      vi.fn(),
    );
    expect(reminder.action).toBeUndefined();
    expect(reminder.message).toBe("channel.deliveryNotice.fallback");
  });

  it("collapses repeats of the same peer and code into one reminder slot", () => {
    const first = deliveryNoticeReminder(notice, t, vi.fn());
    const again = deliveryNoticeReminder(notice, t, vi.fn());
    const other = deliveryNoticeReminder(
      { ...notice, error_code: "CHANNEL_REPLY_QUOTA_EXHAUSTED" },
      t,
      vi.fn(),
    );
    expect(first.id).toBe(again.id);
    expect(first.id).not.toBe(other.id);
  });
});
