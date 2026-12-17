import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PREF_KEY_OPEN_WITH } from "../open-with/openWithConstants";
import { emptyPrefs, serializeOpenWithPrefs } from "../open-with/openWithPrefs";

const openChatFile = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const invokeCmd = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const revealRange = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../chat-peek/openFromChat", () => ({ openChatFile }));
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../stores/editorStore", () => ({
  useEditorStore: (selector: (s: { revealRange: typeof revealRange }) => unknown) =>
    selector({ revealRange }),
}));

import { FileSearchResults } from "./FileSearchResults";

const PATH = "D:\\proj\\docs\\notes.md";

function renderResults() {
  render(
    <FileSearchResults
      files={[{ path: PATH, matches: [{ line: 3, column: 1, preview: "hit" }] } as never]}
      matchCount={1}
      status={null}
      degraded={false}
    />,
  );
}

beforeEach(() => {
  openChatFile.mockClear();
  invokeCmd.mockClear();
  revealRange.mockClear();
  useUiPreferences.setState({ values: {} });
});

describe("FileSearchResults (search result entry)", () => {
  it("opens the file header in-app by default; a hit line still jumps in the editor", () => {
    renderResults();
    fireEvent.click(screen.getByTitle(PATH));
    expect(openChatFile).toHaveBeenCalledWith(PATH, { range: undefined, direct: false });
    fireEvent.click(screen.getByText("hit"));
    expect(revealRange).toHaveBeenCalledWith(PATH, 3, 3);
  });

  it("follows the default-open setting for the file header", () => {
    useUiPreferences.setState({
      values: {
        [PREF_KEY_OPEN_WITH]: serializeOpenWithPrefs({
          ...emptyPrefs(),
          exts: { md: "external:typora" },
        }),
      },
    });
    renderResults();
    fireEvent.click(screen.getByTitle(PATH));
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_OPEN_IN_EXTERNAL_EDITOR, {
      editorId: "typora",
      path: PATH,
      line: null,
    });
    expect(openChatFile).not.toHaveBeenCalled();
  });
});
