import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useEditorStore } from "../../stores/editorStore";
import { newFileTab } from "../../stores/editorTabs";
import { EDITOR_TAB_DEFERRED } from "./constants";
import { EditorBody } from "./EditorBody";

vi.mock("../../platform/invoke", () => ({
  invokeCmd: vi.fn(async () => undefined),
  CommandError: { is: () => false },
}));

const PATH = "/ws/a.ts";
const ensureLoaded = vi.fn(async () => undefined);

function renderBody(deferred: FileEditorTabDeferred) {
  const tab = { ...newFileTab(PATH), loading: false, deferred };
  render(
    <EditorBody
      tab={tab}
      preview={false}
      threadId={null}
      onChange={() => undefined}
      onSave={() => undefined}
      onSelectionCharsChange={() => undefined}
    />,
  );
}

type FileEditorTabDeferred = ReturnType<typeof newFileTab>["deferred"];

beforeEach(() => {
  ensureLoaded.mockClear();
  useEditorStore.setState({ ensureLoaded });
});

describe("EditorBody deferred tabs", () => {
  it("auto: loads on mount without user action", () => {
    renderBody(EDITOR_TAB_DEFERRED.AUTO);
    expect(ensureLoaded).toHaveBeenCalledWith(PATH);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("manual: waits for the load button", () => {
    renderBody(EDITOR_TAB_DEFERRED.MANUAL);
    expect(ensureLoaded).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button"));
    expect(ensureLoaded).toHaveBeenCalledWith(PATH);
  });
});
