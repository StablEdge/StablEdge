// @vitest-environment jsdom
/** 输入框占位文字的优先级；个人身份（Q-305）的通用占位不提「@ 联系同事」。 */
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { useAuthStore } from "../../stores/authStore";
import {
  COMPOSER_PLACEHOLDER_KEY,
  useComposerPlaceholder,
  type ComposerPlaceholderOptions,
} from "./useComposerPlaceholder";

const BASE: ComposerPlaceholderOptions = { readOnly: false, variant: "general" };

function placeholderOf(options: ComposerPlaceholderOptions): string {
  return renderHook(() => useComposerPlaceholder(options)).result.current;
}

describe("useComposerPlaceholder", () => {
  afterEach(() => useAuthStore.setState({ principalKind: null }));

  it("企业和未登录用通用占位，个人身份换成不带同事的那句", () => {
    useAuthStore.setState({ principalKind: "enterprise" });
    expect(placeholderOf(BASE)).toBe(COMPOSER_PLACEHOLDER_KEY.GENERAL);
    useAuthStore.setState({ principalKind: null });
    expect(placeholderOf(BASE)).toBe(COMPOSER_PLACEHOLDER_KEY.GENERAL);
    useAuthStore.setState({ principalKind: "personal" });
    expect(placeholderOf(BASE)).toBe(COMPOSER_PLACEHOLDER_KEY.PERSONAL);
  });

  it("子代理 > 只读 > 构建 > 专注模式，个人身份不影响这几种", () => {
    useAuthStore.setState({ principalKind: "personal" });
    expect(placeholderOf({ ...BASE, subagentPlaceholder: "steer", readOnly: true })).toBe("steer");
    expect(placeholderOf({ ...BASE, readOnly: true, variant: "builder" })).toBe(
      COMPOSER_PLACEHOLDER_KEY.SUBAGENT_READ_ONLY,
    );
    expect(placeholderOf({ ...BASE, variant: "builder" })).toBe(COMPOSER_PLACEHOLDER_KEY.BUILDER);
    expect(placeholderOf({ ...BASE, focusPlaceholder: "focus" })).toBe("focus");
  });
});
