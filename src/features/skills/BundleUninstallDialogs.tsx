import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { SkillInfo } from "../../components/Skills/skillTypes";
import { skillDisplayName, skillSourceKey } from "../../components/Skills/skillTypes";
import type { SkillBundleSummary } from "../../platform/skillInstall";
import { PreviewConfirmDialog } from "../../shared/ui/PreviewConfirmDialog";
import { isManualBundle, skillRemovedWithBundle } from "./skillBundles";

interface BundleUninstallDialogsProps {
  bundle: SkillBundleSummary;
  /** 已装载列表里的成员（二次确认里按「将卸载 / 只移出」分开列出）。 */
  members: readonly SkillInfo[];
  onClose: () => void;
  /**
   * 连成员一起卸载（沿用整组卸载）：只卸载用户自己装的成员，内置 / 插件 / 企业 / 市场 /
   * 第三方只移出合集；企业发布成员整组拒绝的检查在宿主。
   */
  onUninstall: () => Promise<unknown>;
  /** 只解散手动合集，Skill 全部保留。 */
  onDissolve: () => Promise<unknown>;
}

type Step = "dissolve" | "members";

/** 名单一行：只有名称和（可选的）来源标签，绝不读取或展示 Skill 描述、正文。 */
interface MemberLine {
  key: string;
  name: string;
  tag?: string;
}

function MemberList({
  label,
  lines,
  testId,
}: {
  label: string;
  lines: readonly MemberLine[];
  testId: string;
}) {
  if (lines.length === 0) return null;
  return (
    <div data-testid={testId}>
      <p className="text-caption text-fg-muted">{label}</p>
      <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto text-caption text-fg">
        {lines.map((line) => (
          <li key={line.key} className="break-all">
            {line.name}
            {line.tag && <span className="ml-2 text-fg-muted">{line.tag}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * 合集的「卸载」：安装生成的合集照旧连成员卸载（一次确认并列出成员）；
 * 手动合集默认只解散、保留 Skill，「连成员一起卸载」要再确认一次并列出名单。
 * 名单分两段：用户自己装的「将卸载」，其他来源「只移出合集、不删除」。
 */
export function BundleUninstallDialogs({
  bundle,
  members,
  onClose,
  onUninstall,
  onDissolve,
}: BundleUninstallDialogsProps) {
  const { t } = useTranslation("skills");
  const manual = isManualBundle(bundle);
  const [step, setStep] = useState<Step>(manual ? "dissolve" : "members");
  const [pending, setPending] = useState(false);
  const count = members.length;
  const removed: MemberLine[] = members
    .filter(skillRemovedWithBundle)
    .map((m) => ({ key: m.name, name: skillDisplayName(m) }));
  // 只移出的成员来自别的通道（含企业）：标出来源，便于用户看清为什么不删。
  const kept: MemberLine[] = members
    .filter((m) => !skillRemovedWithBundle(m))
    .map((m) => ({
      key: m.name,
      name: skillDisplayName(m),
      tag: t(`source.${skillSourceKey(m)}`),
    }));

  const finish = async (action: () => Promise<unknown>) => {
    setPending(true);
    try {
      await action();
    } finally {
      setPending(false);
      onClose();
    }
  };

  if (step === "dissolve") {
    return (
      <PreviewConfirmDialog
        title={t("bundle.dissolve.title")}
        description={t("bundle.dissolve.description", { name: bundle.name, count })}
        cancelLabel={t("uninstall.cancel")}
        confirmLabel={t("bundle.dissolve.confirm")}
        secondaryConfirmLabel={t("bundle.dissolve.withMembers")}
        confirming={pending}
        onCancel={onClose}
        onConfirm={() => void finish(onDissolve)}
        onSecondaryConfirm={() => setStep("members")}
      >
        <p className="text-caption text-fg-muted">{t("bundle.dissolve.keepHint")}</p>
      </PreviewConfirmDialog>
    );
  }

  return (
    <PreviewConfirmDialog
      title={t("bundle.uninstallTitle")}
      description={
        kept.length > 0
          ? t("bundle.uninstallMixedDescription", {
              name: bundle.name,
              count: removed.length,
              kept: kept.length,
            })
          : t("bundle.uninstallDescription", { name: bundle.name, count: removed.length })
      }
      cancelLabel={t("uninstall.cancel")}
      confirmLabel={t("uninstall.confirm")}
      danger
      confirming={pending}
      onCancel={onClose}
      onConfirm={() => void finish(onUninstall)}
    >
      <div className="space-y-3">
        <MemberList
          label={t("bundle.uninstallMembers")}
          lines={removed}
          testId="bundle-uninstall-removed"
        />
        <MemberList
          label={t("bundle.uninstallKeptMembers")}
          lines={kept}
          testId="bundle-uninstall-kept"
        />
      </div>
    </PreviewConfirmDialog>
  );
}
