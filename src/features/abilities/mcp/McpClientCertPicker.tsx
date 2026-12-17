import { useTranslation } from "react-i18next";
import { pickFilePath } from "../../../platform/dialog";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../../settings/ui/settingsStyles";
import { CLIENT_CERT_FILE_EXTENSIONS } from "./constantsCredentials";
import { withCertFiles, type McpCredentialRow } from "./mcpCredentialModel";

/**
 * 客户端证书行的右栏：选证书文件（可以是证书 + 私钥在同一个 PEM 里）、可选的单独私钥文件。
 * 只显示文件名；路径交给宿主读文件、校验并算哈希，私钥内容不经过前端。
 */
export function McpClientCertPicker({
  row,
  onChange,
}: {
  row: McpCredentialRow;
  onChange: (next: McpCredentialRow) => void;
}) {
  const { t } = useTranslation("skills");
  const pick = async (title: string) =>
    pickFilePath({
      title,
      filters: [{ name: t("mcp.credential.cert.filter"), extensions: CLIENT_CERT_FILE_EXTENSIONS }],
    });
  const pickCert = async () => {
    const path = await pick(t("mcp.credential.cert.pickCert"));
    if (path) onChange(withCertFiles(row, path, ""));
  };
  const pickKey = async () => {
    const path = await pick(t("mcp.credential.cert.pickKey"));
    if (path && row.certPath) onChange(withCertFiles(row, row.certPath, path));
  };
  const status = row.certPath
    ? t("mcp.credential.cert.chosen", { name: row.name })
    : row.set
      ? t("mcp.credential.cert.savedPlaceholder")
      : t("mcp.credential.cert.none");

  return (
    <div className="min-w-0 space-y-1" data-testid="mcp-client-cert-picker">
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => void pickCert()}
          className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
        >
          {t("mcp.credential.cert.pickCert")}
        </button>
        <button
          type="button"
          disabled={!row.certPath}
          onClick={() => void pickKey()}
          className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
        >
          {t("mcp.credential.cert.pickKey")}
        </button>
      </div>
      <span className="block truncate text-micro text-fg-subtle">{status}</span>
    </div>
  );
}
