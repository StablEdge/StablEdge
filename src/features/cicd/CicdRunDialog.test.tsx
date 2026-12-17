import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CicdPreflight, CicdWorkflow } from "../../generated/commands";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { useEditorStore } from "../../stores/editorStore";

const mocks = vi.hoisted(() => ({ invokeCmd: vi.fn() }));

vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: mocks.invokeCmd,
}));

import { CicdRunDialog } from "./CicdRunDialog";
import { useCicdStore } from "./cicdStore";

const ROOT = "D:\\proj";
const WORKFLOW: CicdWorkflow = {
  id: "release.yml",
  name: "Release",
  path: ".github/workflows/release.yml",
  dispatchable: true,
  inputs: [
    {
      name: "channel",
      description: null,
      kind: "choice",
      required: true,
      default: null,
      options: ["beta", "stable"],
    },
    { name: "tag", description: null, kind: "string", required: true, default: null, options: [] },
  ],
  specInputs: false,
  costly: false,
  pinned: false,
  alias: null,
  locallyModified: false,
  lint: [],
};

function setup(preflight: CicdPreflight) {
  mocks.invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.CICD_PREFLIGHT) return preflight;
    if (cmd === CMD.CICD_DISPATCH) {
      return {
        trackingKey: "k",
        run: {
          id: "9",
          number: 3,
          name: "Release",
          configPath: null,
          branch: "main",
          commit: "c1",
          event: "workflow_dispatch",
          state: "queued",
          webUrl: null,
          createdAt: null,
          updatedAt: null,
          attempt: 1,
        },
      };
    }
    throw new Error(`unexpected ${cmd}`);
  });
  useCicdStore.getState().openRunDialog({ root: ROOT, workflow: WORKFLOW, branch: "main" });
  render(<CicdRunDialog />);
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  mocks.invokeCmd.mockReset();
  useCicdStore.setState(useCicdStore.getInitialState(), true);
  useEditorStore.setState({ tabs: [], activeKey: null });
});

describe("CicdRunDialog", () => {
  it("警告项需勾选确认、必填参数填完才能运行；运行后打开详情标签", async () => {
    setup({
      branch: "main",
      checks: [{ kind: "unpushed_commits", level: "warn", count: 2, runId: null }],
    });
    const submit = await screen.findByTestId("cicd-run-submit");
    await screen.findByText("本地有 2 个提交还没推送，云端会运行远端版本");
    expect(submit).toBeDisabled();

    fireEvent.change(screen.getByTestId("cicd-input-tag"), { target: { value: "v1.2" } });
    expect(submit).toBeDisabled();
    fireEvent.click(screen.getByTestId("cicd-run-ack"));
    expect(submit).toBeEnabled();

    fireEvent.click(submit);
    await waitFor(() =>
      expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.CICD_DISPATCH, {
        rootPath: ROOT,
        workflowId: "release.yml",
        branch: "main",
        inputs: { channel: "beta", tag: "v1.2" },
        acknowledged: true,
      }),
    );
    await waitFor(() => expect(useCicdStore.getState().runDialog).toBeNull());
    expect(useEditorStore.getState().tabs.some((t) => t.kind === "cicd_run")).toBe(true);
  });

  it("有阻断项时不能运行，也不提供确认勾选", async () => {
    setup({
      branch: "main",
      checks: [{ kind: "branch_unpublished", level: "block", count: null, runId: null }],
    });
    await screen.findByText("分支还没有发布到远端，请先发布");
    fireEvent.change(screen.getByTestId("cicd-input-tag"), { target: { value: "v1" } });
    expect(screen.getByTestId("cicd-run-submit")).toBeDisabled();
    expect(screen.queryByTestId("cicd-run-ack")).toBeNull();
  });
});
