import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeCommand } = vi.hoisted(() => ({
  invokeCommand: vi.fn(),
}));

vi.mock("./invoke", () => ({
  invokeCommand,
}));

import {
  addSkillBundleMembers,
  commitSkillInstall,
  createSkillBundle,
  dissolveSkillBundle,
  removeSkillBundleMembers,
  renameSkillBundle,
  commitSkillInstallMany,
  listSkillBundles,
  previewSkillInstall,
  setSkillBundleEnabled,
  toSkillInstallError,
  uninstallSkillBundle,
} from "./skillInstall";
import { CMD } from "./commands";

describe("skillInstall platform adapter", () => {
  beforeEach(() => {
    invokeCommand.mockReset();
  });

  it("uses the preview command with the typed request envelope", async () => {
    const response = {
      preview_token: "preview-1",
      expires_at: 1,
      source_type: "local_directory",
      source_hash: "source-hash",
      source_trust: "local",
      install_root: "D:/account/skills/user",
      candidates: [],
      risks: [],
    };
    invokeCommand.mockResolvedValue(response);

    await expect(
      previewSkillInstall({ source: { type: "local_directory", path: "D:/skills/demo" } }),
    ).resolves.toBe(response);
    expect(invokeCommand).toHaveBeenCalledWith(CMD.SKILL_INSTALL_PREVIEW, {
      request: { source: { type: "local_directory", path: "D:/skills/demo" } },
      scopeToken: expect.anything(),
    });
  });

  it("passes candidate and risk confirmations to commit", async () => {
    invokeCommand.mockResolvedValue({
      installed: true,
      name: "demo",
      candidate_hash: "candidate-hash",
      synced_count: 1,
    });
    const request = {
      preview_token: "preview-1",
      candidate_id: "candidate-1",
      candidate_hash: "candidate-hash",
    };

    await commitSkillInstall(request);

    expect(invokeCommand).toHaveBeenCalledWith(CMD.SKILL_INSTALL_COMMIT, {
      request,
      scopeToken: expect.anything(),
    });
  });

  it("sends camelCase batch request with optional bundle", async () => {
    invokeCommand.mockResolvedValue({ installed: ["a", "b"], bundleId: "b1" });

    await commitSkillInstallMany("preview-1", ["c1", "c2"], { name: "pack" });
    expect(invokeCommand).toHaveBeenCalledWith(CMD.SKILL_INSTALL_COMMIT_MANY, {
      request: { previewToken: "preview-1", candidateIds: ["c1", "c2"], bundle: { name: "pack" } },
      scopeToken: expect.anything(),
    });

    await commitSkillInstallMany("preview-2", ["c1"]);
    expect(invokeCommand).toHaveBeenLastCalledWith(CMD.SKILL_INSTALL_COMMIT_MANY, {
      request: { previewToken: "preview-2", candidateIds: ["c1"], bundle: null },
      scopeToken: expect.anything(),
    });
  });

  it("routes bundle list / toggle / uninstall to their commands", async () => {
    invokeCommand.mockResolvedValue([]);
    await listSkillBundles();
    expect(invokeCommand).toHaveBeenLastCalledWith(CMD.SKILL_BUNDLE_LIST);

    await setSkillBundleEnabled("b1", false);
    expect(invokeCommand).toHaveBeenLastCalledWith(CMD.SKILL_BUNDLE_SET_ENABLED, {
      bundleId: "b1",
      enabled: false,
      scopeToken: expect.anything(),
    });

    invokeCommand.mockResolvedValue(null);
    await expect(uninstallSkillBundle("b1")).resolves.toBeUndefined();
    expect(invokeCommand).toHaveBeenLastCalledWith(CMD.SKILL_BUNDLE_UNINSTALL, {
      bundleId: "b1",
      scopeToken: expect.anything(),
    });
  });

  it("routes manual bundle create / add / rename / remove / dissolve", async () => {
    const summary = { id: "b1", name: "pack" };
    invokeCommand.mockResolvedValue(summary);
    await expect(createSkillBundle("pack", ["u1", "u2"])).resolves.toBe(summary);
    expect(invokeCommand).toHaveBeenLastCalledWith(CMD.SKILL_BUNDLE_CREATE, {
      name: "pack",
      skillUuids: ["u1", "u2"],
      scopeToken: expect.anything(),
    });

    await addSkillBundleMembers("b1", ["u3"]);
    expect(invokeCommand).toHaveBeenLastCalledWith(CMD.SKILL_BUNDLE_ADD_MEMBERS, {
      bundleId: "b1",
      skillUuids: ["u3"],
      scopeToken: expect.anything(),
    });

    await renameSkillBundle("b1", "renamed");
    expect(invokeCommand).toHaveBeenLastCalledWith(CMD.SKILL_BUNDLE_RENAME, {
      bundleId: "b1",
      name: "renamed",
      scopeToken: expect.anything(),
    });

    invokeCommand.mockResolvedValue(null);
    await expect(removeSkillBundleMembers("b1", ["u1"])).resolves.toBeNull();
    expect(invokeCommand).toHaveBeenLastCalledWith(CMD.SKILL_BUNDLE_REMOVE_MEMBERS, {
      bundleId: "b1",
      skillUuids: ["u1"],
      scopeToken: expect.anything(),
    });

    invokeCommand.mockResolvedValue(2);
    await expect(dissolveSkillBundle("b1")).resolves.toBe(2);
    expect(invokeCommand).toHaveBeenLastCalledWith(CMD.SKILL_BUNDLE_DISSOLVE, {
      bundleId: "b1",
      scopeToken: expect.anything(),
    });
  });

  it("preserves structured command errors for the UI", () => {
    expect(
      toSkillInstallError({
        code: "SKILL_INSTALL_SOURCE_INVALID",
        message: "SKILL.md is missing",
        retryable: true,
      }),
    ).toEqual({
      code: "SKILL_INSTALL_SOURCE_INVALID",
      message: "SKILL.md is missing",
      retryable: true,
    });
  });
});
