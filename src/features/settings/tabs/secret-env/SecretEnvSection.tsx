import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ForgePlatform, SecretEnvEntry } from "../../../../generated/commands";
import { SECRET_ENV_GROUP_NAME_MAX_CHARS } from "../../../../generated/secretEnvProtocol";
import { invokeCmd } from "../../../../platform/invoke";
import { CMD } from "../../../../platform/commands";
import { requireAccountScopeToken } from "../../../../platform/accountScope";
import { SecretInput } from "../../../../shared/ui/SecretInput";
import { SettingsActionButton, SettingsSection } from "../../ui/SettingsRows";
import { SecretEnvGroupList, type SecretEnvGroupActions } from "./SecretEnvGroupList";
import { SecretEnvForgeConfirm } from "./SecretEnvForgeConfirm";
import { SECRET_ENV_INPUT_CLASS } from "./SecretEnvRow";
import { forgeTokenPlatform } from "./forgeTokenEnv";

const EMPTY_DRAFT = { name: "", description: "", value: "", group: "" };

/** 等用户确认的代码托管令牌（L8）。 */
interface PendingForge {
  name: string;
  platform: ForgePlatform;
}

/**
 * 密钥环境变量：按命名组列出（Q-84，组可改名 / 解散，变量可移组），查看值、改值、删除、手动新增。
 * 值只在用户点击查看时逐个取出，30 秒后自动隐藏；agent 只能在执行命令时按名字或整组注入，看不到值。
 * 新增代码托管令牌（GH_TOKEN 等，宿主会连成账号）时先就地确认，用户同意才提交（L8）。
 */
export function SecretEnvSection({ onError }: { onError: (message: string) => void }) {
  const { t } = useTranslation("settings");
  const [entries, setEntries] = useState<SecretEnvEntry[]>([]);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [pendingForge, setPendingForge] = useState<PendingForge | null>(null);
  const [connecting, setConnecting] = useState(false);

  const load = useCallback(async () => {
    try {
      setEntries(await invokeCmd(CMD.SECRET_ENV_LIST, {}));
    } catch (e) {
      onError(String(e));
    }
  }, [onError]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 写操作都返回最新列表；失败时报错并返回 false（组已满 / 重名等错误码原样显示）。 */
  const apply = async (write: () => Promise<SecretEnvEntry[]>) => {
    try {
      setEntries(await write());
      return true;
    } catch (e) {
      onError(String(e));
      return false;
    }
  };

  const save = (name: string, value: string, description: string, group: string | null = null) =>
    apply(() =>
      invokeCmd(CMD.SECRET_ENV_SET, {
        items: [{ name, value }],
        description,
        group,
        threadId: null,
        scopeToken: requireAccountScopeToken(),
      }),
    );

  const remove = async (name: string) => {
    try {
      await invokeCmd(CMD.SECRET_ENV_DELETE, {
        names: [name],
        threadId: null,
        scopeToken: requireAccountScopeToken(),
      });
      // 代码托管令牌不在这里删（D10，只能去代码托管账号断开），这里只会删普通条目。
      setEntries((prev) => prev.filter((entry) => entry.name !== name));
    } catch (e) {
      onError(String(e));
    }
  };

  const reveal = async (name: string) => {
    try {
      return await invokeCmd(CMD.SECRET_ENV_REVEAL, {
        name,
        scopeToken: requireAccountScopeToken(),
      });
    } catch (e) {
      onError(String(e));
      return null;
    }
  };

  const actions: SecretEnvGroupActions = {
    onSave: (name, value, description) => save(name, value, description),
    onDelete: remove,
    onReveal: reveal,
    onRename: (groupId, name) =>
      apply(() =>
        invokeCmd(CMD.SECRET_ENV_GROUP_RENAME, {
          groupId,
          name,
          scopeToken: requireAccountScopeToken(),
        }),
      ),
    onMove: async (names, group) => {
      await apply(() =>
        invokeCmd(CMD.SECRET_ENV_GROUP_MOVE, {
          names,
          group,
          scopeToken: requireAccountScopeToken(),
        }),
      );
    },
    onDissolve: async (groupId) => {
      await apply(() =>
        invokeCmd(CMD.SECRET_ENV_GROUP_DISSOLVE, {
          groupId,
          scopeToken: requireAccountScopeToken(),
        }),
      );
    },
  };

  const submit = async (name: string) => {
    if (await save(name, draft.value, draft.description, draft.group.trim() || null)) {
      setDraft(EMPTY_DRAFT);
    }
  };

  // 代码托管令牌一存就连成账号，先就地问一次，不悄悄建账号。
  const add = async () => {
    const name = draft.name.trim().toUpperCase();
    if (!name || !draft.value) return;
    const platform = forgeTokenPlatform(name);
    if (platform) {
      setPendingForge({ name, platform });
      return;
    }
    await submit(name);
  };

  const connectForge = async () => {
    if (!pendingForge || connecting) return;
    setConnecting(true);
    try {
      await submit(pendingForge.name);
    } finally {
      setConnecting(false);
      setPendingForge(null);
    }
  };

  const editName = (name: string) => {
    setPendingForge(null);
    setDraft((d) => ({ ...d, name }));
  };

  return (
    // 页名已是「密钥环境变量」，不挂同名小节标题（12-01）。
    <SettingsSection description={t("agent.secretEnv.description")}>
      {entries.length === 0 ? (
        <div className="px-4 py-3 text-caption text-fg-subtle">{t("agent.secretEnv.empty")}</div>
      ) : (
        <SecretEnvGroupList entries={entries} actions={actions} />
      )}
      {/* 用途和值都可能很长：各占一行，填完能整句 / 整串看一遍再添加。 */}
      <div className="space-y-2 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <input
            value={draft.name}
            onChange={(e) => editName(e.target.value)}
            aria-label={t("agent.secretEnv.name")}
            placeholder={t("agent.secretEnv.namePlaceholder")}
            className={`${SECRET_ENV_INPUT_CLASS} flex-1`}
          />
          <input
            value={draft.group}
            maxLength={SECRET_ENV_GROUP_NAME_MAX_CHARS}
            onChange={(e) => setDraft((d) => ({ ...d, group: e.target.value }))}
            aria-label={t("agent.secretEnv.groupOptional")}
            placeholder={t("agent.secretEnv.groupOptional")}
            className={`${SECRET_ENV_INPUT_CLASS} w-32 font-sans`}
          />
        </div>
        <input
          value={draft.description}
          onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
          aria-label={t("agent.secretEnv.purpose")}
          placeholder={t("agent.secretEnv.purpose")}
          className={`${SECRET_ENV_INPUT_CLASS} w-full font-sans`}
        />
        <div className="flex items-center gap-2">
          <SecretInput
            autoComplete="off"
            value={draft.value}
            onChange={(e) => setDraft((d) => ({ ...d, value: e.target.value }))}
            aria-label={t("agent.secretEnv.value")}
            placeholder={t("agent.secretEnv.value")}
            wrapperClassName="flex-1"
            className={`${SECRET_ENV_INPUT_CLASS} w-full`}
          />
          <SettingsActionButton
            inline
            disabled={!draft.name.trim() || !draft.value || pendingForge !== null}
            onClick={() => void add()}
          >
            {t("agent.secretEnv.add")}
          </SettingsActionButton>
        </div>
        {pendingForge ? (
          <SecretEnvForgeConfirm
            name={pendingForge.name}
            platform={pendingForge.platform}
            busy={connecting}
            onConfirm={() => void connectForge()}
            onCancel={() => setPendingForge(null)}
          />
        ) : null}
      </div>
    </SettingsSection>
  );
}
