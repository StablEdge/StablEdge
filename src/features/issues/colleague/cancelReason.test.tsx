import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const {
  CANCEL_REASON_KEY,
  COLLEAGUE_HISTORY_SEPARATOR,
  TASK_REASON_CODE,
  cancelReasonKey,
  localizeReasonCodes,
} = await import("./cancelReason");
const { TaskCancelReason } = await import("./TaskStatusParts");
const { ASSIGNEE_TEST_ID } = await import("./taskActionConstants");

const read = (relative: string) => readFileSync(resolve(process.cwd(), relative), "utf8");
const echo = (key: string) => `<${key}>`;

/**
 * 契约样例：与宿主 `src-tauri/src/issues/colleague/remote.rs` 测试
 * `issues::colleague::remote::tests::history_text_member_left_matches_frontend_contract` 里的
 * `CONTRACT_SAMPLE_MEMBER_LEFT` 必须一致（宿主 `history_text` 生成的完整正文）。
 */
const CONTRACT_SAMPLE_MEMBER_LEFT = "cancelled：member_left";

describe("系统收回原因码 → 文案", () => {
  it("两个已知码映射到各自文案键", () => {
    expect(cancelReasonKey("member_left")).toBe(CANCEL_REASON_KEY.member_left);
    expect(cancelReasonKey("assigner_left")).toBe(CANCEL_REASON_KEY.assigner_left);
  });

  it("null / 空串 / 不认识的码不出文案（用户自己取消时码为 null）", () => {
    expect(cancelReasonKey(null)).toBeNull();
    expect(cancelReasonKey(undefined)).toBeNull();
    expect(cancelReasonKey("")).toBeNull();
    expect(cancelReasonKey("other_code")).toBeNull();
    expect(cancelReasonKey("toString")).toBeNull();
  });

  it("与宿主 REASON_CODE_* 一致", () => {
    const rust = read("src-tauri/src/issues/colleague/constants.rs");
    expect(rust).toContain(`REASON_CODE_MEMBER_LEFT: &str = "${TASK_REASON_CODE.memberLeft}";`);
    expect(rust).toContain(`REASON_CODE_ASSIGNER_LEFT: &str = "${TASK_REASON_CODE.assignerLeft}";`);
  });

  it("zh-CN 与 en-US 都有文案", () => {
    for (const locale of ["zh-CN", "en-US"]) {
      const pages = JSON.parse(read(`src/i18n/locales/${locale}/pages.json`)) as Record<
        string,
        unknown
      >;
      for (const key of Object.values(CANCEL_REASON_KEY)) {
        expect(typeof pages[key]).toBe("string");
      }
    }
  });
});

describe("状态历史正文里的原因码", () => {
  it("只替换已知码，未知码与其他段原样保留", () => {
    expect(localizeReasonCodes("status", "cancelled：member_left", echo)).toBe(
      `cancelled：<${CANCEL_REASON_KEY.member_left}>`,
    );
    expect(localizeReasonCodes("status", "cancelled：assigner_left：说明", echo)).toBe(
      `cancelled：<${CANCEL_REASON_KEY.assigner_left}>：说明`,
    );
    expect(localizeReasonCodes("status", "cancelled：weird_code", echo)).toBe(
      "cancelled：weird_code",
    );
    expect(localizeReasonCodes("status", "accepted", echo)).toBe("accepted");
    expect(localizeReasonCodes("status", "", echo)).toBe("");
  });

  it("契约样例：宿主生成的 member_left 正文替换成 zh-CN 文案", () => {
    const zh = JSON.parse(read("src/i18n/locales/zh-CN/pages.json")) as Record<string, string>;
    const t = (key: string) => zh[key] ?? key;
    const memberLeft = zh[CANCEL_REASON_KEY.member_left];
    expect(memberLeft).toBe("负责人已离开企业，任务已自动取消");
    expect(localizeReasonCodes("status", CONTRACT_SAMPLE_MEMBER_LEFT, t)).toBe(
      `cancelled${COLLEAGUE_HISTORY_SEPARATOR}${memberLeft}`,
    );
  });

  it("非 status 种类（备注等用户文字）不替换", () => {
    expect(localizeReasonCodes("note", "member_left", echo)).toBe("member_left");
  });
});

describe("TaskCancelReason", () => {
  it("已知码显示文案，null 与未知码不画", () => {
    const { rerender } = render(<TaskCancelReason reasonCode="member_left" />);
    expect(screen.getByTestId(ASSIGNEE_TEST_ID.cancelReason).textContent).toBe(
      CANCEL_REASON_KEY.member_left,
    );
    rerender(<TaskCancelReason reasonCode={null} />);
    expect(screen.queryByTestId(ASSIGNEE_TEST_ID.cancelReason)).toBeNull();
    rerender(<TaskCancelReason reasonCode="other_code" />);
    expect(screen.queryByTestId(ASSIGNEE_TEST_ID.cancelReason)).toBeNull();
  });
});
