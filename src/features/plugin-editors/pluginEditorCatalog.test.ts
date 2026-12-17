import { describe, expect, it } from "vitest";
import type { PluginRecord } from "../../generated/commands";
import { pluginChoicesForExt } from "../open-with/openWithCatalog";
import {
  candidatesForExt,
  findCandidate,
  mapPluginEditorCandidates,
  promptCandidatesForExt,
} from "./pluginEditorCatalog";
import { parsePluginEditorPrefs } from "./pluginEditorPrefs";

const EDITOR = {
  id: "drawio",
  title: "Draw.io",
  workspace: "main",
  extensions: ["drawio", "dio"],
  priority: "option",
  mode: "readonly",
};

function record(
  overrides: { status?: string; granted?: string[]; editors?: unknown[] } = {},
): PluginRecord {
  return {
    plugin_id: "com.example.draw",
    version: "1.0.0",
    source: "test",
    status: overrides.status ?? "enabled",
    manifest: {
      plugin_id: "com.example.draw",
      name: "Draw",
      version: "1.0.0",
      contributions: {
        workspaces: [{ id: "main", title: "Draw", entrypoint: "payload/ui/index.html" }],
        editors: overrides.editors ?? [EDITOR],
      },
    },
    permissions: [],
    granted_permissions: overrides.granted ?? ["ui.workspace"],
    installed_at: 0,
    updated_at: 0,
  } as unknown as PluginRecord;
}

describe("mapPluginEditorCandidates", () => {
  it("lists editors of enabled plugins whose workspace is granted ui.workspace", () => {
    const candidates = mapPluginEditorCandidates([record()]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      pluginId: "com.example.draw",
      editorId: "drawio",
      mode: "readonly",
      extensions: ["drawio", "dio"],
    });
    expect(findCandidate(candidates, "com.example.draw", "drawio")).toBeDefined();
    expect(findCandidate(candidates, "com.example.draw", "other")).toBeUndefined();
  });

  it("drops disabled plugins and ungranted workspaces", () => {
    expect(mapPluginEditorCandidates([record({ status: "disabled" })])).toEqual([]);
    expect(mapPluginEditorCandidates([record({ granted: [] })])).toEqual([]);
  });

  it("drops editors attached to an unknown workspace", () => {
    const editors = [{ ...EDITOR, workspace: "missing" }];
    expect(mapPluginEditorCandidates([record({ editors })])).toEqual([]);
  });

  it("filters by extension and exposes plugin choices to the open-with catalog", () => {
    const candidates = mapPluginEditorCandidates([record()]);
    expect(candidatesForExt(candidates, "dio")).toHaveLength(1);
    expect(candidatesForExt(candidates, "png")).toEqual([]);
    expect(candidatesForExt(candidates, "")).toEqual([]);
    expect(pluginChoicesForExt("drawio", candidates)).toEqual(["plugin:com.example.draw/drawio"]);
  });

  it("puts default-priority editors first and keeps option ones out of the prompt", () => {
    const editors = [
      { ...EDITOR, id: "viewer", priority: "option" },
      { ...EDITOR, id: "drawio", priority: "default" },
      { ...EDITOR, id: "lite", priority: "option" },
    ];
    const candidates = mapPluginEditorCandidates([record({ editors })]);
    expect(candidates.map((item) => item.priority)).toEqual(["option", "default", "option"]);
    const ordered = candidatesForExt(candidates, "drawio").map((item) => item.editorId);
    expect(ordered).toEqual(["drawio", "viewer", "lite"]);
    expect(pluginChoicesForExt("drawio", candidates)).toEqual([
      "plugin:com.example.draw/drawio",
      "plugin:com.example.draw/viewer",
      "plugin:com.example.draw/lite",
    ]);
    const prompt = promptCandidatesForExt(candidates, "drawio").map((item) => item.editorId);
    expect(prompt).toEqual(["drawio"]);
    expect(promptCandidatesForExt(candidates.slice(0, 1), "drawio")).toEqual([]);
  });
});

describe("parsePluginEditorPrefs", () => {
  it("keeps plugin choices and default, drops junk and wrong versions", () => {
    const raw = JSON.stringify({
      v: 1,
      exts: { DRAWIO: "plugin:a/b", dio: "default", bad: "system", n: 3 },
    });
    expect(parsePluginEditorPrefs(raw).exts).toEqual({ drawio: "plugin:a/b", dio: "default" });
    expect(parsePluginEditorPrefs(JSON.stringify({ v: 9, exts: { a: "default" } })).exts).toEqual(
      {},
    );
    expect(parsePluginEditorPrefs("{oops").exts).toEqual({});
  });
});
