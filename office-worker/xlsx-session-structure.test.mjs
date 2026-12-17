/**
 * 会话里的结构类 op 和快照回滚（xlsx-session-structure.mjs）：走真实的 zip-read / 会话 / 草稿，不打桩。
 * 夹具见 xlsx-fixture.test-helper.mjs：数据（sheetId 1）A1..A3 = 10/20/30，A4 = SUM(A1:A3)。
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import "./xlsx-draft-register.mjs";
import { createSessionAdapter } from "./xlsx-draft-adapter.mjs";
import { applyDraftOps } from "./xlsx-draft-ops.mjs";
import { buildFixtureBase64 } from "./xlsx-fixture.test-helper.mjs";
import {
  closeSession,
  ensureSheetSources,
  openSessionForPath,
  partOverrides,
  readPart,
  sheetData,
} from "./xlsx-session.mjs";
import { peekDraft, structuralEnv } from "./xlsx-session-edit.mjs";
import { XLSX_SESSION_RESTORE, editStructural, isStructuralBatch } from "./xlsx-session-structure.mjs";

const dir = mkdtempSync(join(tmpdir(), "xlsx-session-structure-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const ensureSources = (session) => ensureSheetSources(session, session.sheets.map((sheet) => sheet.sheetId));
const createAdapter = (session) => createSessionAdapter(session, sheetData);

let session;
let env;
beforeEach(async () => {
  const path = join(dir, `in-${Date.now()}-${Math.random()}.xlsx`);
  writeFileSync(path, Buffer.from(await buildFixtureBase64(), "base64"));
  session = await openSessionForPath(path, { tmpDir: dir });
  env = structuralEnv(session, { ensureSources, createAdapter });
  await ensureSources(session);
});
afterEach(() => closeSession(session));

function sheetXml() {
  return readPart(session, session.sheets[0].path).toString("utf8");
}

/** 某格 XML 里的 <v> 值；没有这格返回 undefined。 */
function cellValue(ref) {
  const match = sheetXml().match(new RegExp(`<c r="${ref}"[^>]*>(.*?)</c>`));
  return match?.[1].match(/<v>([^<]*)<\/v>/)?.[1];
}

describe("会话结构类 op", () => {
  it("只有改值的批次不走结构类路径；有插行或回滚就走", () => {
    expect(isStructuralBatch([{ kind: "xlsx_set_range_values", sheet_id: "1", range: "A1", values: [["1"]] }])).toBe(
      false,
    );
    expect(isStructuralBatch([{ kind: "xlsx_insert_rows", sheet_id: "1", start_row: 2, count: 1 }])).toBe(true);
    expect(isStructuralBatch([{ kind: XLSX_SESSION_RESTORE, snapshot: 1 }])).toBe(true);
  });

  it("插行前先把草稿写进表 XML；回滚换回部件和草稿，回滚的反向还是回滚", async () => {
    applyDraftOps(env.drafts.ensure(session), [
      { kind: "xlsx_set_range_values", sheet_id: "1", range: "A1", values: [["99"]] },
    ]);
    const draftBefore = peekDraft(session);

    const done = await editStructural(session, env, [
      { kind: "xlsx_insert_rows", sheet_id: "1", start_row: 2, count: 1 },
    ]);
    expect(done.rev).toBe(1);
    expect(done.inverse).toEqual([{ kind: XLSX_SESSION_RESTORE, snapshot: 1 }]);
    expect(done.layoutChanged).toContain("1");
    expect(done.patches).toEqual([]);
    expect(cellValue("A1")).toBe("99");
    expect(cellValue("A3")).toBe("20");
    expect(peekDraft(session)).toBeNull();

    const undone = await editStructural(session, env, done.inverse);
    expect(undone.rev).toBe(2);
    expect(undone.inverse).toEqual([{ kind: XLSX_SESSION_RESTORE, snapshot: 2 }]);
    expect(partOverrides(session).size).toBe(0);
    expect(cellValue("A2")).toBe("20");
    expect(peekDraft(session)).toBe(draftBefore);
    expect(peekDraft(session).inputAt("1", 1, 0)).toBe("99");

    const redone = await editStructural(session, env, undone.inverse);
    expect(redone.rev).toBe(3);
    expect(cellValue("A3")).toBe("20");
  });

  it("同一个快照只能回滚一次；回滚必须单独一批", async () => {
    const done = await editStructural(session, env, [
      { kind: "xlsx_insert_rows", sheet_id: "1", start_row: 2, count: 1 },
    ]);
    await editStructural(session, env, done.inverse);
    await expect(editStructural(session, env, done.inverse)).rejects.toMatchObject({ code: "OFFICE_OP_INVALID" });
    await expect(
      editStructural(session, env, [...done.inverse, { kind: "xlsx_insert_rows", sheet_id: "1", start_row: 2, count: 1 }]),
    ).rejects.toMatchObject({ code: "OFFICE_OP_INVALID" });
  });

  it("中途失败整批不生效：部件、草稿（含同批先改的值）、rev 都不动", async () => {
    applyDraftOps(env.drafts.ensure(session), [
      { kind: "xlsx_set_range_values", sheet_id: "1", range: "A1", values: [["99"]] },
    ]);
    const draftBefore = peekDraft(session);
    await expect(
      editStructural(session, env, [
        { kind: "xlsx_set_range_values", sheet_id: "1", range: "A1", values: [["5"]] },
        { kind: "xlsx_insert_rows", sheet_id: "1", start_row: 2, count: 1 },
        { kind: "xlsx_insert_rows", sheet_id: "不存在", start_row: 2, count: 1 },
      ]),
    ).rejects.toMatchObject({ code: "OFFICE_SHEET_NOT_FOUND" });
    expect(session.rev).toBe(0);
    expect(partOverrides(session).size).toBe(0);
    expect(cellValue("A2")).toBe("20");
    expect(peekDraft(session)).toBe(draftBefore);
    expect(draftBefore.inputAt("1", 1, 0)).toBe("99");
  });
});
