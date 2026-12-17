import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import { useLocalModePrompt } from "./useLocalModePrompt";

const listWorkerPolicyGrants = vi.hoisted(() => vi.fn());
const grantWorkerPolicy = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock("../../platform/pluginWorkers", () => ({ listWorkerPolicyGrants, grantWorkerPolicy }));

const LOCAL_PLUGIN = {
  pluginId: "com.stabledge.pc-control",
  workers: [{ id: "main", isolation: "dev_unrestricted", executionPolicy: "sandbox" }],
} as KnowledgePlugin;

function Harness({ plugin }: { plugin: KnowledgePlugin }) {
  const { ensure, dialog } = useLocalModePrompt();
  const [result, setResult] = useState("pending");
  return (
    <>
      <button type="button" onClick={() => void ensure(plugin).then((ok) => setResult(String(ok)))}>
        enable
      </button>
      <output>{result}</output>
      {dialog}
    </>
  );
}

describe("useLocalModePrompt", () => {
  beforeEach(() => {
    listWorkerPolicyGrants.mockReset().mockResolvedValue([]);
    grantWorkerPolicy.mockClear();
  });

  it("passes plugins without local-mode workers straight through", async () => {
    const plugin = {
      pluginId: "com.example.plain",
      workers: [{ id: "main", isolation: "sandboxed_plugin", executionPolicy: "sandbox" }],
    } as KnowledgePlugin;
    render(<Harness plugin={plugin} />);
    fireEvent.click(screen.getByText("enable"));
    expect(await screen.findByText("true")).toBeInTheDocument();
    expect(listWorkerPolicyGrants).not.toHaveBeenCalled();
  });

  it("skips the prompt when local mode is already granted", async () => {
    listWorkerPolicyGrants.mockResolvedValue([{ worker_id: "main", policy: "unrestricted" }]);
    render(<Harness plugin={LOCAL_PLUGIN} />);
    fireEvent.click(screen.getByText("enable"));
    expect(await screen.findByText("true")).toBeInTheDocument();
    expect(
      screen.queryByText("pluginWorkers.policy.unrestrictedTitleNamed"),
    ).not.toBeInTheDocument();
  });

  it("does not enable when the user declines", async () => {
    render(<Harness plugin={LOCAL_PLUGIN} />);
    fireEvent.click(screen.getByText("enable"));
    await screen.findByText("pluginWorkers.policy.unrestrictedTitleNamed");
    fireEvent.click(screen.getByRole("button", { name: "pluginWorkers.cancel" }));
    expect(await screen.findByText("false")).toBeInTheDocument();
    expect(grantWorkerPolicy).not.toHaveBeenCalled();
  });

  it("grants local mode before enabling when the user allows it", async () => {
    render(<Harness plugin={LOCAL_PLUGIN} />);
    fireEvent.click(screen.getByText("enable"));
    await screen.findByText("pluginWorkers.policy.unrestrictedTitleNamed");
    fireEvent.click(screen.getByRole("checkbox", { name: /unrestrictedAcknowledgement/ }));
    fireEvent.click(screen.getByRole("button", { name: "pluginWorkers.policy.grantAndRun" }));
    expect(await screen.findByText("true")).toBeInTheDocument();
    await waitFor(() =>
      expect(grantWorkerPolicy).toHaveBeenCalledWith(
        "com.stabledge.pc-control",
        "main",
        "unrestricted",
        true,
      ),
    );
  });

  it("asks once for all ungranted local workers and grants them together", async () => {
    const plugin = {
      pluginId: "com.example.multi",
      workers: [
        { id: "main", isolation: "dev_unrestricted", executionPolicy: "sandbox" },
        { id: "helper", isolation: "dev_unrestricted", executionPolicy: "sandbox" },
        { id: "spare", isolation: "dev_unrestricted", executionPolicy: "sandbox" },
      ],
    } as KnowledgePlugin;
    listWorkerPolicyGrants.mockResolvedValue([{ worker_id: "spare", policy: "unrestricted" }]);
    render(<Harness plugin={plugin} />);
    fireEvent.click(screen.getByText("enable"));
    expect(await screen.findAllByText("pluginWorkers.policy.unrestrictedTitleNamed")).toHaveLength(
      1,
    );
    fireEvent.click(screen.getByRole("checkbox", { name: /unrestrictedAcknowledgement/ }));
    fireEvent.click(screen.getByRole("button", { name: "pluginWorkers.policy.grantAndRun" }));
    expect(await screen.findByText("true")).toBeInTheDocument();
    expect(grantWorkerPolicy).toHaveBeenCalledTimes(2);
    expect(grantWorkerPolicy).toHaveBeenCalledWith(
      "com.example.multi",
      "main",
      "unrestricted",
      true,
    );
    expect(grantWorkerPolicy).toHaveBeenCalledWith(
      "com.example.multi",
      "helper",
      "unrestricted",
      true,
    );
    expect(
      screen.queryByText("pluginWorkers.policy.unrestrictedTitleNamed"),
    ).not.toBeInTheDocument();
  });
});
