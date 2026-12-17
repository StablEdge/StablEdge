import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { PAGE_PRIMARY_BUTTON_CLASS } from "../../../shared/ui/pageHeaderStyles";
import { TRANSPORT_STDIO } from "./constants";
import { mcpApi, mcpErrorText } from "./mcpApi";
import { McpCredentialRows } from "./McpCredentialRows";
import {
  credentialRowsProblem,
  rowsFromStatus,
  rowsToInputs,
  type McpCredentialRow,
} from "./mcpCredentialModel";

/**
 * 详情·密钥：两栏输入（名称 / 密钥），每条显示类型、来源、是否已保存，永不回显值。
 * 保存时把所有行（新值、类型）与被删的键一起交给宿主；提交前先清空输入框，值不在组件
 * 状态里多留。新增 / 删除条目会改配置里的引用，服务器需要重新确认；只改值或类型不影响信任。
 * OAuth 登录属于 P3，这里不出现。
 */
export function McpSecretsTab({
  serverId,
  transport = TRANSPORT_STDIO,
  onChanged,
}: {
  serverId: string;
  transport?: string;
  onChanged: () => void;
}) {
  const { t } = useTranslation("skills");
  const [rows, setRows] = useState<McpCredentialRow[] | null>(null);
  const [removed, setRemoved] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRows(rowsFromStatus(await mcpApi.secretStatus(serverId)));
      setRemoved([]);
      setDirty(false);
      setError(null);
    } catch (e) {
      setError(mcpErrorText(e));
    }
  }, [serverId]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    if (!rows) return;
    const inputs = rowsToInputs(rows);
    // 先清空输入框再等宿主：值不在组件状态里多留一刻。
    setRows(rows.map((row) => ({ ...row, value: "" })));
    setBusy(true);
    setError(null);
    try {
      setRows(rowsFromStatus(await mcpApi.saveCredentials(serverId, inputs, removed)));
      setRemoved([]);
      setDirty(false);
      onChanged();
    } catch (e) {
      setError(mcpErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  const problem = rows ? credentialRowsProblem(rows, transport) : null;
  return (
    <div className="space-y-3">
      <p className="text-caption text-fg-muted">{t("mcp.secrets.hint")}</p>
      {error && (
        <InlineAlert tone="danger" role="alert">
          {error}
        </InlineAlert>
      )}
      {rows && rows.length === 0 && removed.length === 0 && (
        <p className="text-caption text-fg-muted">{t("mcp.secrets.empty")}</p>
      )}
      {rows && (
        <McpCredentialRows
          rows={rows}
          transport={transport}
          allowClientCert={transport !== TRANSPORT_STDIO}
          onChange={(next) => {
            setRows(next);
            setDirty(true);
          }}
          onRemove={(row) => {
            const key = row.key;
            if (key) setRemoved((prev) => [...prev, key]);
          }}
        />
      )}
      {removed.length > 0 && (
        <p className="text-micro text-warning">{t("mcp.credential.removeHint")}</p>
      )}
      <div className="flex justify-end">
        <button
          type="button"
          disabled={busy || !dirty || Boolean(problem)}
          onClick={() => void save()}
          className={PAGE_PRIMARY_BUTTON_CLASS}
        >
          {t("mcp.secrets.save")}
        </button>
      </div>
    </div>
  );
}
