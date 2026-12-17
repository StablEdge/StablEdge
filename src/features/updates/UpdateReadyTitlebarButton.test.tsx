import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  UPDATE_READY_TITLEBAR_BUTTON_TEST_ID,
  UpdateReadyTitlebarButton,
} from "./UpdateReadyTitlebarButton";

const mocks = vi.hoisted(() => ({
  readyVersion: null as string | null,
  openModal: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { version?: string }) =>
      options?.version ? `${key}:${options.version}` : key,
  }),
}));
vi.mock("./updateStore", () => ({
  useUpdateStore: (
    selector: (state: { readyVersion: string | null; openModal: () => void }) => unknown,
  ) => selector({ readyVersion: mocks.readyVersion, openModal: mocks.openModal }),
}));

describe("UpdateReadyTitlebarButton", () => {
  beforeEach(() => {
    mocks.readyVersion = null;
    mocks.openModal.mockClear();
  });

  it("安装包没就绪时不占标题栏位置", () => {
    render(<UpdateReadyTitlebarButton />);

    expect(screen.queryByTestId(UPDATE_READY_TITLEBAR_BUTTON_TEST_ID)).toBeNull();
  });

  it("就绪后出现，提示里带版本号，点击打开更新窗口而不是直接重启", () => {
    mocks.readyVersion = "1.1.0";
    render(<UpdateReadyTitlebarButton />);

    const button = screen.getByRole("button", { name: "updates.ready.titlebarHint:1.1.0" });
    expect(button).toHaveTextContent("updates.ready.titlebar");
    fireEvent.click(button);

    expect(mocks.openModal).toHaveBeenCalledOnce();
  });
});
