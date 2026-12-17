import { describe, expect, it } from "vitest";
import { CommandError } from "../../platform/invoke";
import { ISSUE_ERROR } from "../../platform/issueErrorCodes";
import { WITHDRAW_FAILED_REMINDER_ID_PREFIX } from "../../stores/chatActions/turnWithdrawal";
import { OPEN_WITH_TOAST_ID_PREFIX } from "../open-with/openWithConstants";
import { UPDATE_REMINDER_ID } from "../updates/useUpdateCheckScheduler";
import { ISSUE_DRAFT_TITLE_CHARS, ISSUE_REMINDER_LINK_PREFIX } from "./constants";
import {
  alreadyConvertedIssueId,
  draftFromReminder,
  draftFromSelection,
  draftTitle,
} from "./issueDraft";
import { isConvertibleReminder } from "./issueReminders";

describe("issue drafts", () => {
  it("titles a selection by its first non-empty line, capped", () => {
    expect(draftTitle("\n  第一行  \n第二行")).toBe("第一行");
    expect(Array.from(draftTitle("字".repeat(ISSUE_DRAFT_TITLE_CHARS * 2)))).toHaveLength(
      ISSUE_DRAFT_TITLE_CHARS,
    );
  });

  it("keeps the whole selection as description and links the thread when known", () => {
    const draft = draftFromSelection("修一下\n登录报错", "thread-1");
    expect(draft.description).toBe("修一下\n登录报错");
    expect(draft.source).toBe("selection");
    expect(draft.links).toEqual([{ kind: "thread", value: "thread-1", deleted: false }]);
    expect(draftFromSelection("x", null).links).toEqual([]);
  });

  it("prefills from a reminder and links it with the reminder prefix", () => {
    const id = `${WITHDRAW_FAILED_REMINDER_ID_PREFIX}thread-1`;
    const draft = draftFromReminder({ id, title: "撤回失败", message: "请重试" });
    expect(draft).toEqual({
      title: "撤回失败",
      description: "请重试",
      source: "system_reminder",
      links: [{ kind: "reminder", value: `${ISSUE_REMINDER_LINK_PREFIX}${id}`, deleted: false }],
    });
  });

  it("only offers conversion for whitelisted reminders", () => {
    expect(isConvertibleReminder(`${WITHDRAW_FAILED_REMINDER_ID_PREFIX}t`)).toBe(true);
    expect(isConvertibleReminder(`${OPEN_WITH_TOAST_ID_PREFIX}system:/a.txt`)).toBe(true);
    expect(isConvertibleReminder(UPDATE_REMINDER_ID)).toBe(false);
  });

  it("reads the existing issue id from an already-converted error", () => {
    const error = new CommandError({
      code: ISSUE_ERROR.ISSUE_ALREADY_CONVERTED,
      message: "dup",
      retryable: false,
      details: { key: "iss-1" },
    });
    expect(alreadyConvertedIssueId(error)).toBe("iss-1");
    expect(alreadyConvertedIssueId(new Error("x"))).toBeNull();
  });
});
