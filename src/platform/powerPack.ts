/**
 * 功力包（Power Pack）命令的适配边界：清单增删改查与导入导出（宿主 `commands/power_pack`，
 * user.db v68）。业务组件不得直接调用 invokeCommand。错误码见 `ERROR_CODE.POWER_PACK_*`。
 */
import { requireAccountScopeToken } from "./accountScope";
import { invokeCommand } from "./invoke";
import { CMD } from "./commands";
import type {
  PowerPack as GeneratedPowerPack,
  PowerPackDraft as GeneratedPowerPackDraft,
  PowerPackImportPreview as GeneratedPowerPackImportPreview,
  PowerPackMember as GeneratedPowerPackMember,
} from "../generated/commands";

export type PowerPack = GeneratedPowerPack;
export type PowerPackMember = GeneratedPowerPackMember;
export type PowerPackDraft = GeneratedPowerPackDraft;
export type PowerPackImportPreview = GeneratedPowerPackImportPreview;

export async function listPowerPacks(): Promise<PowerPack[]> {
  return invokeCommand<PowerPack[]>(CMD.POWER_PACK_LIST);
}

/** 新建（`packId` 为空）或整包覆盖更新；返回落库后的包。 */
export async function savePowerPack(draft: PowerPackDraft): Promise<PowerPack> {
  return invokeCommand<PowerPack>(CMD.POWER_PACK_SAVE, {
    draft,
    scopeToken: requireAccountScopeToken(),
  });
}

export async function setPowerPackPinned(packId: string, pinned: boolean): Promise<PowerPack> {
  return invokeCommand<PowerPack>(CMD.POWER_PACK_SET_PINNED, {
    packId,
    pinned,
    scopeToken: requireAccountScopeToken(),
  });
}

/** 只删清单，不卸载任何能力；返回是否删到。 */
export async function deletePowerPack(packId: string): Promise<boolean> {
  return invokeCommand<boolean>(CMD.POWER_PACK_DELETE, {
    packId,
    scopeToken: requireAccountScopeToken(),
  });
}

/** 复制成新包；`name` 由调用方按界面语言拼好。 */
export async function duplicatePowerPack(packId: string, name: string): Promise<PowerPack> {
  return invokeCommand<PowerPack>(CMD.POWER_PACK_DUPLICATE, {
    packId,
    name,
    scopeToken: requireAccountScopeToken(),
  });
}

/** 导出文本（`stabledge.power-pack` v1 JSON）。 */
export async function exportPowerPack(packId: string): Promise<string> {
  return invokeCommand<string>(CMD.POWER_PACK_EXPORT_BUILD, { packId });
}

/** 只解析、校验、算落库名，不写库。 */
export async function previewPowerPackImport(text: string): Promise<PowerPackImportPreview> {
  return invokeCommand<PowerPackImportPreview>(CMD.POWER_PACK_IMPORT_PREVIEW, { text });
}

/** 落库（宿主重新解析同一段文本）；从不安装任何能力。 */
export async function commitPowerPackImport(text: string): Promise<PowerPack> {
  return invokeCommand<PowerPack>(CMD.POWER_PACK_IMPORT_COMMIT, {
    text,
    scopeToken: requireAccountScopeToken(),
  });
}
