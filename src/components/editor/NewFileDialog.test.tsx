import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { NewFileDialog } from "./NewFileDialog";

const mocks = vi.hoisted(() => ({
  closeDialog: vi.fn(),
  bumpFileTree: vi.fn(),
  openFile: vi.fn().mockResolvedValue(undefined),
  invokeCmd: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("../../platform/invoke", () => ({ invokeCmd: mocks.invokeCmd }));
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn() },
}));
vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));
vi.mock("../../stores/newFileDialogStore", () => ({
  useNewFileDialogStore: (
    selector: (state: { open: boolean; closeDialog: () => void }) => unknown,
  ) => selector({ open: true, closeDialog: mocks.closeDialog }),
}));
vi.mock("../../stores/workspaceStore", () => ({
  useWorkspaceStore: (
    selector: (state: {
      state: {
        active_workspace: { path: string };
        projects_home: string;
      };
      bumpFileTree: () => void;
    }) => unknown,
  ) =>
    selector({
      state: {
        active_workspace: { path: "C:\\workspace" },
        projects_home: "C:\\projects",
      },
      bumpFileTree: mocks.bumpFileTree,
    }),
}));
vi.mock("../../stores/editorStore", () => ({
  useEditorStore: (selector: (state: { openFile: (path: string) => Promise<void> }) => unknown) =>
    selector({ openFile: mocks.openFile }),
}));

describe("NewFileDialog", () => {
  it("uses the compact modal and creates the submitted file", async () => {
    render(<NewFileDialog />);

    expect(screen.getByRole("dialog", { name: "newFile.title" }).firstElementChild).toHaveClass(
      "w-modal-sm",
    );

    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "notes.md" } });
    fireEvent.submit(input.closest("form")!);

    await waitFor(() => {
      expect(mocks.invokeCmd).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ path: expect.stringContaining("notes.md"), content: "" }),
      );
      expect(mocks.openFile).toHaveBeenCalledWith(expect.stringContaining("notes.md"));
      expect(mocks.closeDialog).toHaveBeenCalledOnce();
    });
  });
});
