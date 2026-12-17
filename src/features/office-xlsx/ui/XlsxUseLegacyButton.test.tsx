// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { initI18n } from "../../../i18n";
import { XlsxUseLegacyButton } from "./XlsxUseLegacyButton";

const SWITCH = "切回旧编辑器";
const HINT = "有未保存的修改";

beforeAll(async () => {
  await initI18n("zh-CN");
});
afterEach(cleanup);

describe("XlsxUseLegacyButton", () => {
  it("没有阻拦时点了就切", () => {
    const onClick = vi.fn();
    render(<XlsxUseLegacyButton onClick={onClick} />);
    const button = screen.getByRole("button", { name: SWITCH });
    expect(button.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("有阻拦原因时不切，悬停能看到原因（不用 disabled，免得提示出不来）", () => {
    const onClick = vi.fn();
    render(<XlsxUseLegacyButton onClick={onClick} blockedHint={HINT} />);
    const button = screen.getByRole("button", { name: SWITCH });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(button.getAttribute("title")).toBe(HINT);
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });
});
