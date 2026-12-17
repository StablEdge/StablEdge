import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));

import { UnsupportedFileHint } from "./UnsupportedFileHint";

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invokeCmd.mockClear();
});

describe("UnsupportedFileHint", () => {
  it("offers the system app and the folder for files the app cannot show", async () => {
    const user = userEvent.setup();
    render(<UnsupportedFileHint path="D:/a/scan.tif" text="不支持" />);
    expect(screen.getByText("不支持")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "系统默认程序打开" }));
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_OPEN_PATH, { path: "D:/a/scan.tif" }),
    );
    await user.click(screen.getByRole("button", { name: "在文件夹中显示" }));
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_REVEAL_IN_EXPLORER, { path: "D:/a/scan.tif" });
  });

  it("only reveals executables", () => {
    render(<UnsupportedFileHint path="D:/a/setup.exe" text="不支持" />);
    expect(screen.queryByRole("button", { name: "系统默认程序打开" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "在文件夹中显示" })).toBeInTheDocument();
  });
});
