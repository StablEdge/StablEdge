import { useTranslation } from "react-i18next";
import { CopyableTemplate } from "./CopyableTemplate";
import { LARK_PERMISSION_IMPORT_JSON, LARK_PERMISSION_SCOPES } from "./larkPermissions";

export function LarkPermissionImport() {
  const { t } = useTranslation("kb");
  return (
    <CopyableTemplate
      title={t("channel.flow.lark.permissionImportTitle")}
      hint={t("channel.flow.lark.permissionImportHint", { count: LARK_PERMISSION_SCOPES.length })}
      copyLabel={t("channel.flow.lark.copyPermissionJson")}
      copiedLabel={t("channel.flow.lark.permissionCopied")}
      text={LARK_PERMISSION_IMPORT_JSON}
    />
  );
}
