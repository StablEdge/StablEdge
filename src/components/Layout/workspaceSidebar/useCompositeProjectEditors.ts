import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import type {
  CompositeMemberInput,
  ConvertMemberInput,
  NestedGitDetectionInfo,
} from "../../../generated/commands";
import { useWorkspaceStore } from "../../../stores/workspaceStore";

/** 联调组「编辑成员」与本地项目「转为联调组」两个弹窗的状态与提交流程。 */
export function useCompositeProjectEditors() {
  const { t } = useTranslation("workspace");
  const {
    compositeMembers,
    loadCompositeMembers,
    updateCompositeMembers,
    detectNestedGit,
    convertToComposite,
  } = useWorkspaceStore(
    useShallow((s) => ({
      compositeMembers: s.compositeMembers,
      loadCompositeMembers: s.loadCompositeMembers,
      updateCompositeMembers: s.updateCompositeMembers,
      detectNestedGit: s.detectNestedGit,
      convertToComposite: s.convertToComposite,
    })),
  );

  const [editingComposite, setEditingComposite] = useState<{ uuid: string; name: string } | null>(
    null,
  );
  const [memberSaving, setMemberSaving] = useState(false);
  const [memberError, setMemberError] = useState<string | null>(null);
  const [converting, setConverting] = useState<{
    uuid: string;
    detection: NestedGitDetectionInfo;
  } | null>(null);
  const [convertSaving, setConvertSaving] = useState(false);
  const [convertError, setConvertError] = useState<string | null>(null);

  /** 打开成员编辑弹窗；抽屉没展开过就没拉过成员，这里补一次再开。 */
  const openMemberEditor = async (uuid: string, name: string) => {
    setMemberError(null);
    setEditingComposite({ uuid, name });
    if (!compositeMembers[uuid]) await loadCompositeMembers(uuid);
  };

  const closeMemberEditor = () => {
    setEditingComposite(null);
    setMemberError(null);
  };

  const saveMembers = async (members: CompositeMemberInput[]) => {
    if (!editingComposite || memberSaving) return;
    setMemberSaving(true);
    setMemberError(null);
    try {
      await updateCompositeMembers(editingComposite.uuid, members);
      setEditingComposite(null);
    } catch (e) {
      setMemberError(e instanceof Error ? e.message : String(e));
    } finally {
      setMemberSaving(false);
    }
  };

  const openConverter = async (uuid: string) => {
    setConvertError(null);
    try {
      const detection = await detectNestedGit(uuid);
      if (!detection.can_convert) {
        window.alert(detection.reason || t("sidebar.convertToCompositeUnavailable"));
        return;
      }
      setConverting({ uuid, detection });
    } catch (e) {
      window.alert(
        t("sidebar.convertToCompositeFailed", {
          error: e instanceof Error ? e.message : String(e),
        }),
      );
    }
  };

  const closeConverter = () => {
    setConverting(null);
    setConvertError(null);
  };

  const saveConversion = async (members: ConvertMemberInput[]) => {
    if (!converting || convertSaving) return;
    setConvertSaving(true);
    setConvertError(null);
    try {
      await convertToComposite(converting.uuid, members);
      setConverting(null);
    } catch (e) {
      setConvertError(e instanceof Error ? e.message : String(e));
    } finally {
      setConvertSaving(false);
    }
  };

  return {
    editingComposite,
    memberSaving,
    memberError,
    openMemberEditor,
    closeMemberEditor,
    saveMembers,
    converting,
    convertSaving,
    convertError,
    openConverter,
    closeConverter,
    saveConversion,
  };
}
