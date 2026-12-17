import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RuleFile, RuleFileList } from "../../../../generated/commands";
import { invokeCmd } from "../../../../platform/invoke";
import { CMD } from "../../../../platform/commands";
import { useWorkspaceStore } from "../../../../stores/workspaceStore";
import { SettingsActionButton, SettingsDropdown, SettingsSection } from "../../ui/SettingsRows";
import { MEMORY_INPUT_CLASS } from "./MemoryEntryRow";
import { RuleFileEditor, type OpenRuleFile } from "./RuleFileEditor";
import { RULE_FORMAL_FILE_NAMES, RULE_TARGET_FILE_NAME } from "./ruleFileConstants";
import type { TransientInput } from "../../ui/useTransientMessage";
import { SettingsLearnMore } from "../../ui/SettingsLearnMore";
import { PROJECT_RULES_SECTIONS } from "../../settingsSections";
import { useSettingsChanged } from "../../useSettingsChanged";

const BADGE = "shrink-0 rounded-chat-tag px-1.5 text-micro";

function RuleRow({ file, onOpen }: { file: RuleFile; onOpen: (file: RuleFile) => void }) {
  const { t } = useTranslation("settings");
  return (
    <div className="flex items-center gap-2 px-4 py-2" data-testid="rule-row">
      <span className="min-w-0 flex-1 break-all font-mono text-caption text-fg">
        {file.relativePath}
      </span>
      {file.deprecated ? (
        <span className={`${BADGE} bg-warning-soft text-warning`}>
          {t("memoryPrompts.rules.deprecated")}
        </span>
      ) : file.effective ? (
        <span className={`${BADGE} bg-chat-inset text-fg-secondary`}>
          {t("memoryPrompts.rules.effective")}
        </span>
      ) : (
        <span className={`${BADGE} bg-chat-inset text-fg-subtle`}>
          {t("memoryPrompts.rules.shadowed")}
        </span>
      )}
      <SettingsActionButton inline onClick={() => onOpen(file)}>
        {t("memoryPrompts.rules.open")}
      </SettingsActionButton>
    </div>
  );
}

/**
 * 项目规则：列出项目内全部 `AGENTS.md` / `AGENTS.override.md`，打开编辑或新建。
 * 旧名（非规范大小写、`.stabledge/AGENTS.md`、已不生效的 `AGENT.md`）只读并提示改名。
 * 这是仅前端可用的直接入口；agent 修改规则仍须经对话里的规则提案卡片。
 */
export function ProjectRulesSection({ onError }: { onError: (message: TransientInput) => void }) {
  const { t } = useTranslation("settings");
  const workspaces = useWorkspaceStore((s) => s.state?.workspaces);
  const activeUuid = useWorkspaceStore((s) => s.state?.active_workspace?.uuid);
  const [workspaceUuid, setWorkspaceUuid] = useState("");
  const [list, setList] = useState<RuleFileList | null>(null);
  const [open, setOpen] = useState<OpenRuleFile | null>(null);
  const [newPath, setNewPath] = useState(RULE_TARGET_FILE_NAME);
  const [newMember, setNewMember] = useState("");

  useEffect(() => {
    if (workspaceUuid || !workspaces?.length) return;
    setWorkspaceUuid(activeUuid ?? workspaces[0].uuid);
  }, [workspaces, activeUuid, workspaceUuid]);

  const load = useCallback(async () => {
    if (!workspaceUuid) return;
    try {
      const next = await invokeCmd(CMD.PROJECT_RULES_LIST, { workspaceUuid });
      setList(next);
      setNewMember((current) => current || next.members[0]?.memberId || "");
    } catch (e) {
      onError(String(e));
    }
  }, [workspaceUuid, onError]);

  useEffect(() => {
    setOpen(null);
    setList(null);
    setNewMember("");
    void load();
  }, [load]);
  // 终端或另一个窗口改了规则文件：只重拉列表，正在编辑的那份不动（保存时按哈希查冲突）。
  useSettingsChanged(PROJECT_RULES_SECTIONS, load);

  const openFile = async (memberId: string, relativePath: string, editable: boolean) => {
    try {
      const read = await invokeCmd(CMD.PROJECT_RULES_READ, {
        workspaceUuid,
        memberId,
        relativePath,
      });
      setOpen({
        memberId,
        relativePath,
        editable,
        content: read.content,
        contentHash: read.exists ? read.contentHash : null,
      });
    } catch (e) {
      onError(String(e));
    }
  };

  const members = list?.members ?? [];
  const grouped = members.map((member) => ({
    member,
    files: (list?.files ?? []).filter((file) => file.memberId === member.memberId),
  }));
  const pathName = newPath.trim().split("/").pop() ?? "";
  const canCreate = RULE_FORMAL_FILE_NAMES.includes(pathName);

  return (
    // 页名已是「项目规则」：不挂同名小节标题，说明一行，生效时机收进了解更多（12-01）。
    <SettingsSection
      description={
        <>
          {t("memoryPrompts.rules.description")}
          <SettingsLearnMore title={t("memoryPrompts.rules.title")}>
            {t("memoryPrompts.rules.descriptionDetail")}
          </SettingsLearnMore>
        </>
      }
    >
      {!workspaces?.length ? (
        <div className="px-4 py-3 text-caption text-fg-subtle">
          {t("memoryPrompts.rules.noProject")}
        </div>
      ) : (
        <>
          <div className="flex items-center gap-2 px-4 py-2.5">
            <div className="w-48 shrink-0">
              <SettingsDropdown
                value={workspaceUuid}
                onChange={setWorkspaceUuid}
                ariaLabel={t("memoryPrompts.rules.project")}
                options={workspaces.map((ws) => ({ value: ws.uuid, label: ws.name }))}
              />
            </div>
            {list && !list.complete && (
              <span className="text-caption text-warning">
                {t("memoryPrompts.rules.incomplete")}
              </span>
            )}
          </div>
          {list && list.files.length === 0 && (
            <div className="px-4 py-2 text-caption text-fg-subtle">
              {t("memoryPrompts.rules.empty")}
            </div>
          )}
          {grouped.map(({ member, files }) =>
            files.length === 0 ? null : (
              <div key={member.memberId}>
                {members.length > 1 && (
                  <div className="bg-chat-inset px-4 py-1.5 text-caption font-medium text-fg-secondary">
                    {member.memberName}
                    {member.remote ? " · SSH" : ""}
                  </div>
                )}
                {files.map((file) => (
                  <RuleRow
                    key={file.relativePath}
                    file={file}
                    onOpen={(f) => void openFile(f.memberId, f.relativePath, f.editable)}
                  />
                ))}
              </div>
            ),
          )}
          <div className="space-y-2 border-t border-chat-divider px-4 py-2.5">
            {members.length > 1 && (
              <div className="w-48">
                <SettingsDropdown
                  value={newMember}
                  onChange={setNewMember}
                  ariaLabel={t("memoryPrompts.rules.member")}
                  options={members.map((member) => ({
                    value: member.memberId,
                    label: member.memberName,
                  }))}
                />
              </div>
            )}
            <div className="flex items-center gap-2">
              <input
                value={newPath}
                onChange={(e) => setNewPath(e.target.value)}
                aria-label={t("memoryPrompts.rules.newPath")}
                placeholder={t("memoryPrompts.rules.newPath")}
                className={`${MEMORY_INPUT_CLASS} min-w-0 flex-1 font-mono`}
              />
              <SettingsActionButton
                inline
                disabled={!canCreate || !newMember}
                onClick={() => void openFile(newMember, newPath.trim(), true)}
              >
                {t("memoryPrompts.rules.create")}
              </SettingsActionButton>
            </div>
          </div>
          {open && (
            <RuleFileEditor
              key={`${open.memberId}:${open.relativePath}:${open.contentHash}`}
              workspaceUuid={workspaceUuid}
              file={open}
              onSaved={(file) => {
                setOpen(file);
                void load();
              }}
              onClose={() => setOpen(null)}
              onError={onError}
            />
          )}
        </>
      )}
    </SettingsSection>
  );
}
