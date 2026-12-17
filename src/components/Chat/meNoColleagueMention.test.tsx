// @vitest-environment jsdom
/** Me（没有 UB 服务）没有同事：输入框占位不提「@ 联系同事」，已发气泡里的 @ 只是普通文字。 */
import { render, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../editor/revealCodeReference", () => ({ revealCodeReference: vi.fn() }));
vi.mock("../../platform/invoke", () => ({ invokeCmd: vi.fn().mockResolvedValue([]) }));
vi.mock("../../platform/buildFlavor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../platform/buildFlavor")>();
  return { ...actual, BUILD_CAPS: { ...actual.BUILD_CAPS, UB_SERVICES: false } };
});

import { CHAT_CHIP_ATTR } from "../../features/chat/chips/chatChipMarker";
import { useAuthStore } from "../../stores/authStore";
import { renderUserContent } from "./UserMessageContent";
import { COMPOSER_PLACEHOLDER_KEY, useComposerPlaceholder } from "./useComposerPlaceholder";

describe("Me 没有 @ 同事", () => {
  it("没登录也用不带同事的通用占位", () => {
    useAuthStore.setState({ principalKind: null });
    const { result } = renderHook(() =>
      useComposerPlaceholder({ readOnly: false, variant: "general" }),
    );
    expect(result.current).toBe(COMPOSER_PLACEHOLDER_KEY.PERSONAL);
  });

  it("气泡里的 @名字 不渲染成提及 chip，原文照常显示", () => {
    const { container } = render(<div>{renderUserContent("@alice 看下 #pptx")}</div>);
    expect(container.querySelectorAll(`[${CHAT_CHIP_ATTR}="mention"]`)).toHaveLength(0);
    expect(container.textContent).toContain("@alice 看下");
  });
});
