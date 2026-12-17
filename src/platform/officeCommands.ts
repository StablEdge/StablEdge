/**
 * Office 宿主命令的 args / result 契约（宿主 `src-tauri/src/commands/office*.rs`、`office_xlsx.rs`、版本历史）。
 *
 * 与 `htmlPreviewCommands.ts` 同样从 `commands.ts` 拆出，经 `interface CommandContracts extends`
 * 合并；命令名常量登记在 `commands.ts` 的 `CMD` 字典。Excel Canvas 会话命令见设计附录 A.1。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface OfficeCommandContracts {
  office_create_pptx: {
    args: { request: P<"officeCreatePptx">[0] };
    result: R<"officeCreatePptx">;
  };
  office_docx_inspect: {
    args: { request: P<"officeDocxInspect">[0] };
    result: R<"officeDocxInspect">;
  };
  /** 受保护的 DOCX「复制一份来改」：同目录生成去掉编辑保护的副本，返回副本路径。 */
  office_docx_unprotected_copy: {
    args: { request: P<"officeDocxUnprotectedCopy">[0] };
    result: R<"officeDocxUnprotectedCopy">;
  };
  office_save_xlsx: {
    args: { request: P<"officeSaveXlsx">[0] };
    result: R<"officeSaveXlsx">;
  };
  office_save_pptx: {
    args: { request: P<"officeSavePptx">[0] };
    result: R<"officeSavePptx">;
  };
  office_save_docx: {
    args: { request: P<"officeSaveDocx">[0] };
    result: R<"officeSaveDocx">;
  };
  office_xlsx_inspect: {
    args: { request: P<"officeXlsxInspect">[0] };
    result: R<"officeXlsxInspect">;
  };
  office_xlsx_open: {
    args: { request: P<"officeXlsxOpen">[0] };
    result: R<"officeXlsxOpen">;
  };
  office_xlsx_layout: {
    args: { request: P<"officeXlsxLayout">[0] };
    result: R<"officeXlsxLayout">;
  };
  office_xlsx_read_blocks: {
    args: { request: P<"officeXlsxReadBlocks">[0] };
    result: R<"officeXlsxReadBlocks">;
  };
  office_xlsx_query: {
    args: { request: P<"officeXlsxQuery">[0] };
    result: R<"officeXlsxQuery">;
  };
  office_xlsx_edit: {
    args: { request: P<"officeXlsxEdit">[0] };
    result: R<"officeXlsxEdit">;
  };
  office_xlsx_close: {
    args: { request: P<"officeXlsxClose">[0] };
    result: R<"officeXlsxClose">;
  };
  office_preferred_external_app: {
    args: Record<string, never>;
    result: R<"officePreferredExternalApp">;
  };
  office_open_external: {
    args: { path: P<"officeOpenExternal">[0] };
    result: R<"officeOpenExternal">;
  };
  office_version_list: {
    args: {
      path: P<"officeVersionList">[0];
      threadId: P<"officeVersionList">[1];
    };
    result: R<"officeVersionList">;
  };
  office_version_list_all: {
    args: { path: P<"officeVersionListAll">[0] };
    result: R<"officeVersionListAll">;
  };
  office_version_restore: {
    args: {
      path: P<"officeVersionRestore">[0];
      threadId: P<"officeVersionRestore">[1];
      versionId: P<"officeVersionRestore">[2];
      scopeToken: P<"officeVersionRestore">[3];
    };
    result: R<"officeVersionRestore">;
  };
}
