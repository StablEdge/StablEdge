import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OfficeReference } from "../../entities/chat";
import { CMD } from "../../platform/commands";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PREF_KEY_OPEN_WITH } from "../../features/open-with/openWithConstants";
import { emptyPrefs, serializeOpenWithPrefs } from "../../features/open-with/openWithPrefs";

const invokeCmd = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const openChatFile = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../features/chat-peek/openFromChat", () => ({ openChatFile }));

import { revealOfficeReference } from "./revealOfficeReference";

const REF = {
  path: "docs/报告.docx",
  pathMode: "workspace_relative",
  workspaceRoot: "D:\\proj\\",
} as unknown as OfficeReference;

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  invokeCmd.mockClear();
  openChatFile.mockClear();
  useUiPreferences.setState({ values: {} });
});

describe("revealOfficeReference (office chip entry)", () => {
  it("opens the referenced document in-app by default", async () => {
    revealOfficeReference(REF);
    await flush();
    expect(openChatFile).toHaveBeenCalledWith("D:\\proj\\docs/报告.docx", {
      range: undefined,
      direct: false,
    });
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("follows the default-open setting", async () => {
    useUiPreferences.setState({
      values: {
        [PREF_KEY_OPEN_WITH]: serializeOpenWithPrefs({ ...emptyPrefs(), exts: { docx: "system" } }),
      },
    });
    revealOfficeReference(REF);
    await flush();
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_OPEN_PATH, { path: "D:\\proj\\docs/报告.docx" });
    expect(openChatFile).not.toHaveBeenCalled();
  });
});
