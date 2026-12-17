/** 「运行命令」一行的数据整理：只用宿主返回的字段，字段不全或不适用时整行不显示。 */
import { describe, expect, it } from "vitest";
import type { IssueExecCapState } from "../../../generated/commands";
import {
  EXEC_CAP_LOCAL_EDIT,
  EXEC_CAP_NO_EXEC,
  EXEC_CHOICE,
  EXEC_DEFAULT_REASON,
} from "./execCapConstants";
import { execCapRowModel } from "./execCapRowModel";

function capState(patch: Partial<IssueExecCapState> = {}): IssueExecCapState {
  return {
    issueId: "i-1",
    external: true,
    cap: EXEC_CAP_NO_EXEC,
    applicable: true,
    effective: EXEC_CHOICE.deny,
    defaultValue: EXEC_CHOICE.deny,
    defaultReason: EXEC_DEFAULT_REASON.notAllowlisted,
    manual: null,
    manualEditable: true,
    ...patch,
  };
}

describe("execCapRowModel", () => {
  it("没有状态、不适用、或旧宿主不带新字段时不显示", () => {
    expect(execCapRowModel(null)).toBeNull();
    expect(execCapRowModel(capState({ applicable: false }))).toBeNull();
    expect(execCapRowModel({ issueId: "i-1", external: true, cap: EXEC_CAP_NO_EXEC })).toBeNull();
    expect(execCapRowModel(capState({ effective: null }))).toBeNull();
    expect(execCapRowModel(capState({ defaultValue: null }))).toBeNull();
  });

  it("没有手动值时跟随默认值，不给恢复默认值", () => {
    const row = execCapRowModel(
      capState({
        cap: EXEC_CAP_LOCAL_EDIT,
        effective: EXEC_CHOICE.allow,
        defaultValue: EXEC_CHOICE.allow,
        defaultReason: EXEC_DEFAULT_REASON.verticalSuperior,
      }),
    );
    expect(row).toEqual({
      value: EXEC_CHOICE.allow,
      defaultValue: EXEC_CHOICE.allow,
      defaultReason: EXEC_DEFAULT_REASON.verticalSuperior,
      manual: null,
      editable: true,
      resettable: false,
    });
  });

  it("有手动值时按手动值显示，可以恢复默认值", () => {
    const row = execCapRowModel(
      capState({
        effective: EXEC_CHOICE.deny,
        defaultValue: EXEC_CHOICE.allow,
        defaultReason: EXEC_DEFAULT_REASON.verticalSuperior,
        manual: EXEC_CHOICE.deny,
      }),
    );
    expect(row?.value).toBe(EXEC_CHOICE.deny);
    expect(row?.defaultValue).toBe(EXEC_CHOICE.allow);
    expect(row?.manual).toBe(EXEC_CHOICE.deny);
    expect(row?.resettable).toBe(true);
  });

  it("手动值和默认值相同也算手动改过", () => {
    const row = execCapRowModel(capState({ manual: EXEC_CHOICE.deny }));
    expect(row?.manual).toBe(EXEC_CHOICE.deny);
    expect(row?.resettable).toBe(true);
  });

  it("能否手动改只读宿主给的字段，没给时按只读", () => {
    expect(execCapRowModel(capState({ manualEditable: false }))?.editable).toBe(false);
    expect(execCapRowModel(capState({ manualEditable: null }))?.editable).toBe(false);
    expect(execCapRowModel(capState({ manualEditable: true }))?.editable).toBe(true);
  });

  it("上级关系未确认时原因照传，生效值是不允许", () => {
    const row = execCapRowModel(capState({ defaultReason: EXEC_DEFAULT_REASON.relationUnknown }));
    expect(row?.defaultReason).toBe(EXEC_DEFAULT_REASON.relationUnknown);
    expect(row?.value).toBe(EXEC_CHOICE.deny);
    expect(execCapRowModel(capState({ defaultReason: null }))?.defaultReason).toBeNull();
  });
});
