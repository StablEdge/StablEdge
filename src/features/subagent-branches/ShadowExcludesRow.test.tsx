import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SHADOW_RULE_MAX_CHARS, SHADOW_RULES_MAX } from "./constants";
import { ShadowExcludesRow } from "./ShadowExcludesRow";
import { parseShadowRules } from "./shadowRules";

const settings = vi.hoisted(() => ({
  fetchAgentGeneralSettings: vi.fn(async () => ({ subagent_shadow_excludes: ["assets/raw/"] })),
  patchAgentGeneralSettings: vi.fn(async (patch: { subagent_shadow_excludes: string[] }) => ({
    subagent_shadow_excludes: patch.subagent_shadow_excludes,
  })),
}));
vi.mock("../settings/tabs/agent/generalSettings", () => settings);

beforeEach(() => {
  settings.fetchAgentGeneralSettings.mockClear();
  settings.patchAgentGeneralSettings.mockClear();
});

describe("parseShadowRules", () => {
  it("trims, drops blanks, duplicates and over-long rules, and caps the count", () => {
    const tooLong = "x".repeat(SHADOW_RULE_MAX_CHARS + 1);
    expect(parseShadowRules("  a/ \r\n\n*.log\na/\n" + tooLong)).toEqual(["a/", "*.log"]);
    const many = Array.from({ length: SHADOW_RULES_MAX + 5 }, (_, i) => `r${i}`).join("\n");
    expect(parseShadowRules(many)).toHaveLength(SHADOW_RULES_MAX);
  });
});

describe("ShadowExcludesRow", () => {
  it("loads saved rules and saves the normalized draft", async () => {
    const user = userEvent.setup();
    const onError = vi.fn();
    render(<ShadowExcludesRow onError={onError} />);
    await waitFor(() => expect(entries()).toEqual(["assets/raw/"]));
    const save = saveButton();
    expect(save).toBeDisabled();

    await user.type(input(), "  *.psd  {Enter}assets/raw/{Enter}");
    expect(entries()).toEqual(["assets/raw/", "*.psd"]);
    // 有上限时显示「n/上限」计数（文案取决于是否加载了 i18n，这里只认计数在）。
    expect(screen.getByTestId("list-editor-count")).toBeInTheDocument();
    expect(save).toBeEnabled();
    expect(screen.getByText(UNSAVED)).toBeInTheDocument();
    await user.click(save);

    expect(settings.patchAgentGeneralSettings).toHaveBeenCalledWith({
      subagent_shadow_excludes: ["assets/raw/", "*.psd"],
    });
    await waitFor(() => expect(entries()).toEqual(["assets/raw/", "*.psd"]));
    expect(save).toBeDisabled();
    expect(screen.queryByText(UNSAVED)).not.toBeInTheDocument();
    expect(onError).not.toHaveBeenCalled();
  });

  it("X2：撤销回到已保存的规则，不写入", async () => {
    const user = userEvent.setup();
    render(<ShadowExcludesRow onError={vi.fn()} />);
    await waitFor(() => expect(entries()).toEqual(["assets/raw/"]));
    await user.type(input(), "build/{Enter}");
    await user.click(screen.getByRole("button", { name: UNDO }));

    expect(entries()).toEqual(["assets/raw/"]);
    expect(screen.queryByText(UNSAVED)).not.toBeInTheDocument();
    expect(settings.patchAgentGeneralSettings).not.toHaveBeenCalled();
  });

  it("X2：有未保存修改时离开页面会被拦下，没有修改时不拦", async () => {
    const user = userEvent.setup();
    render(<ShadowExcludesRow onError={vi.fn()} />);
    await waitFor(() => expect(entries()).toEqual(["assets/raw/"]));
    expect(leaveBlocked()).toBe(false);
    await user.type(input(), "build/{Enter}");
    expect(leaveBlocked()).toBe(true);
  });

  it("超长的规则留在列表里标红，保存时被丢掉", async () => {
    const user = userEvent.setup();
    const tooLong = "y".repeat(SHADOW_RULE_MAX_CHARS + 1);
    render(<ShadowExcludesRow onError={vi.fn()} />);
    await waitFor(() => expect(entries()).toEqual(["assets/raw/"]));
    fireEvent.change(input(), { target: { value: tooLong } });
    fireEvent.keyDown(input(), { key: "Enter" });
    await user.type(input(), "tmp/{Enter}");

    const invalid = screen.getAllByTestId("list-editor-item")[1] as HTMLElement;
    expect(invalid).toHaveAttribute("data-invalid", "true");
    expect(invalid.querySelector('[role="alert"]')).not.toBeNull();
    await user.click(saveButton());
    expect(settings.patchAgentGeneralSettings).toHaveBeenCalledWith({
      subagent_shadow_excludes: ["assets/raw/", "tmp/"],
    });
  });

  it("reports a failed save", async () => {
    const user = userEvent.setup();
    const onError = vi.fn();
    settings.patchAgentGeneralSettings.mockRejectedValueOnce(new Error("boom"));
    render(<ShadowExcludesRow onError={onError} />);
    await waitFor(() => expect(entries()).toEqual(["assets/raw/"]));
    await user.type(input(), "build-cache/{Enter}");
    await user.click(saveButton());
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
  });
});

const UNSAVED = /有未保存的修改|page\.unsaved/;
const UNDO = /^(撤销|page\.undo)$/;

function saveButton() {
  return screen.getByRole("button", { name: /保存规则|agent\.shadowExcludes\.save/ });
}

function leaveBlocked() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

function input() {
  return screen.getByRole("textbox", { name: /新增排除规则|agent\.shadowExcludes\.inputLabel/ });
}

function entries() {
  return screen.queryAllByTestId("list-editor-item").map((item) => item.textContent);
}
