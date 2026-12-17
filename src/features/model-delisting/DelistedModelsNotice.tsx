import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle } from "../../shared/ui/icons";
import { getChannelConfig, setChannelConfig } from "../../api/channel";
import { ModelCascader } from "../../components/Chat/ModelSelector";
import type { ChannelConfig } from "../../generated/commands";
import { logger } from "../../platform/log";
import { useModelStore, type ChatModel } from "../../stores/modelStore";
import { AGENT_SLOTS, type AgentSlot } from "../../stores/modelAssignments";
import { MODEL_CATALOG_READY, isAutoModelKey, isDelistedModelKey } from "../../stores/modelCatalog";
import { ModalShell } from "../../shared/ui/ModalShell";
import { delistedSignature, findDelistedModels, type DelistedModels } from "./delistedModels";
import { assignmentSaveErrorKey, useDelistedSlotNoticeStore } from "./delistedSlotNotice";

const NOTHING_DELISTED: DelistedModels = { roles: [], connections: [] };

/** 角色行的三种状态：仍引用下架模型 / 已被自动改成跟随默认 / 本弹窗里刚改选好。 */
type RoleRowStatus = "pending" | "followDefault" | "replaced";

interface RoleRow {
  slot: AgentSlot;
  /** 原来引用的（已下架）模型 key。 */
  modelKey: string;
  status: RoleRowStatus;
  /** 级联选择器当前显示的 key：待改选显示原 key（标已下架），跟随默认为空，改选后为新 key。 */
  selectedKey: string;
}

/** 本弹窗里刚改选好的角色：槽位 → 原（已下架）key 与新 key。 */
type ReplacedRoles = Partial<Record<AgentSlot, { from: string; to: string }>>;

function buildRoleRows(
  delisted: DelistedModels,
  catalogReady: boolean,
  models: ChatModel[],
  assignments: Partial<Record<AgentSlot, string>>,
  cleared: Partial<Record<AgentSlot, string>>,
  replaced: ReplacedRoles,
): RoleRow[] {
  return AGENT_SLOTS.flatMap((slot): RoleRow[] => {
    const live = delisted.roles.find((role) => role.slot === slot);
    if (live) {
      return [{ slot, modelKey: live.modelKey, status: "pending", selectedKey: live.modelKey }];
    }
    const current = (assignments[slot] ?? "").trim();
    const clearedKey = cleared[slot];
    if (catalogReady && current === "" && isDelistedModelKey(models, clearedKey)) {
      return [{ slot, modelKey: clearedKey.trim(), status: "followDefault", selectedKey: "" }];
    }
    const done = replaced[slot];
    if (done && current === done.to) {
      return [{ slot, modelKey: done.from, status: "replaced", selectedKey: done.to }];
    }
    return [];
  });
}

/**
 * 模型目录更新后，设置里引用的模型被下架时弹窗，逐项就地改选。
 *
 * 不替用户挑替代模型：角色和连接各自的用途不同，静默换成"列表第一个"可能换上一个又贵又慢
 * 的模型，而用户完全不知道。改选一个角色时，其余引用下架模型的角色会被自动改成「跟随默认」
 * （否则整笔写入会被 sidecar 拒绝），这些行留在弹窗里标出来，用户仍可接着改选。只剩已改好的行
 * 时弹窗自己消失；"稍后"只压住这一组，再下架一个会重新弹。
 */
export function DelistedModelsNotice() {
  const { t } = useTranslation("settings");
  const { t: tKb } = useTranslation("kb");
  const models = useModelStore((state) => state.models);
  const catalogReady = useModelStore((state) => state.catalogStatus === MODEL_CATALOG_READY);
  const assignments = useModelStore((state) => state.assignments);
  const updateAssignment = useModelStore((state) => state.updateAssignment);
  const cleared = useDelistedSlotNoticeStore((state) => state.cleared);
  const [channel, setChannel] = useState<ChannelConfig | null>(null);
  const [dismissed, setDismissed] = useState("");
  const [replaced, setReplaced] = useState<ReplacedRoles>({});
  const [error, setError] = useState<string | null>(null);

  // 连接配置不在任何 store 里；目录每更新一次重读一次，免得拿旧配置报一个已修好的连接。
  useEffect(() => {
    if (!catalogReady) return;
    let cancelled = false;
    getChannelConfig()
      .then((config) => {
        if (!cancelled) setChannel(config);
      })
      .catch((reason) => logger.warn("[model-delisting] channel config unavailable", reason));
    return () => {
      cancelled = true;
    };
  }, [catalogReady, models]);

  const delisted = useMemo(
    () =>
      catalogReady
        ? findDelistedModels(models, assignments, channel?.accounts ?? [])
        : NOTHING_DELISTED,
    [catalogReady, models, assignments, channel],
  );
  const roleRows = useMemo(
    () => buildRoleRows(delisted, catalogReady, models, assignments, cleared, replaced),
    [delisted, catalogReady, models, assignments, cleared, replaced],
  );
  const signature = [
    delistedSignature(delisted),
    ...roleRows
      .filter((row) => row.status === "followDefault")
      .map((row) => `cleared:${row.slot}:${row.modelKey}`),
  ]
    .filter(Boolean)
    .join("|");
  // 签名只由「还没改好」的行组成：只剩已改好的行时为空，弹窗收起。
  const visible = catalogReady && signature !== "" && signature !== dismissed;

  // 全部改好后不再记着「刚改好」的行，免得下一次弹窗把上一轮的结果也列出来。
  useEffect(() => {
    if (!visible && Object.keys(replaced).length > 0) setReplaced({});
  }, [visible, replaced]);

  if (!visible) return null;

  const close = () => {
    setDismissed(signature);
    setReplaced({});
  };
  const save = async (task: () => Promise<unknown>) => {
    setError(null);
    try {
      await task();
    } catch (reason) {
      logger.warn("[model-delisting] replacement failed", reason);
      setError(t(assignmentSaveErrorKey(reason, "model.delisted.saveFailed")));
    }
  };
  // 先记下「已改选」再写：store 乐观更新后这一行立刻显示新模型，写失败回滚后又回到待改选。
  const replaceRole = (row: RoleRow, modelKey: string) =>
    save(async () => {
      setReplaced((prev) => ({ ...prev, [row.slot]: { from: row.modelKey, to: modelKey } }));
      try {
        await updateAssignment(row.slot, modelKey);
      } catch (reason) {
        setReplaced(({ [row.slot]: _failed, ...rest }) => rest);
        throw reason;
      }
    });
  const replaceConnection = (accountId: string, modelKey: string) => {
    if (!channel) return;
    const accounts = (channel.accounts ?? []).map((account) =>
      account.account_id === accountId ? { ...account, model_key: modelKey } : account,
    );
    void save(async () => setChannel(await setChannelConfig({ ...channel, accounts })));
  };

  return (
    <ModalShell
      title={
        <span className="flex items-center gap-2">
          <AlertTriangle size={18} className="text-warning" />
          {t("model.delisted.title")}
        </span>
      }
      maxWidthClass="max-w-xl"
      onClose={close}
      footer={
        <button
          type="button"
          onClick={close}
          className="rounded-lg px-3 py-2 text-body text-fg-muted hover:bg-surface-hover"
        >
          {t("model.delisted.later")}
        </button>
      }
    >
      <p className="text-body text-fg-muted">{t("model.delisted.desc")}</p>
      <ul className="mt-4 space-y-2">
        {roleRows.map((row) => (
          <DelistedRow
            key={`role:${row.slot}`}
            label={t(`model.role.${row.slot}.title`)}
            modelKey={row.modelKey}
            hint={row.status === "followDefault" ? t("model.delisted.followDefault") : null}
            selectedKey={row.selectedKey}
            models={models}
            onReplace={(key) => void replaceRole(row, key)}
          />
        ))}
        {delisted.connections.map((item) => (
          <DelistedRow
            key={`conn:${item.provider}:${item.accountId}`}
            label={`${tKb(`channel.providerName.${item.provider}`)} · ${item.accountId}`}
            modelKey={item.modelKey}
            hint={null}
            selectedKey={item.modelKey}
            models={models}
            onReplace={(key) => replaceConnection(item.accountId, key)}
          />
        ))}
      </ul>
      {error && <p className="mt-3 text-caption text-danger">{error}</p>}
    </ModalShell>
  );
}

function DelistedRow({
  label,
  modelKey,
  hint,
  selectedKey,
  models,
  onReplace,
}: {
  label: string;
  modelKey: string;
  hint: string | null;
  selectedKey: string;
  models: ChatModel[];
  onReplace: (modelKey: string) => void;
}) {
  return (
    <li className="flex items-center gap-3 rounded-lg border border-line px-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="truncate text-body text-fg">{label}</div>
        <div className="truncate font-mono text-caption text-danger line-through">{modelKey}</div>
        {hint && <div className="truncate text-caption text-warning">{hint}</div>}
      </div>
      <div className="w-56 shrink-0">
        <ModelCascader
          models={models}
          selectedKey={selectedKey}
          placement="down"
          triggerVariant="field"
          onSelectModel={(key) => {
            if (key && !isAutoModelKey(key) && key !== selectedKey) onReplace(key);
          }}
        />
      </div>
    </li>
  );
}
