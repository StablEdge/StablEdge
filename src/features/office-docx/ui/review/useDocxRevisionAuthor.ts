import { useTranslation } from "react-i18next";
import { create } from "zustand";

import { useAuthStore } from "../../../../stores/authStore";
import { selfDisplayName } from "../../../../stores/authSelfNames";
import { DOCX_REVISION_AUTHOR_MAX_LENGTH } from "../../constants";

/**
 * 修订人：默认取本人显示名（Q-315：真名 → 昵称 → 用户名），都没有时用「未知作者」。
 * 编辑器里改的名字只在本次运行内有效（内存 store，不持久化、不写设置），所有 docx 编辑器共用。
 */
interface RevisionAuthorOverride {
  override: string | null;
  setOverride: (name: string | null) => void;
}

export const useDocxRevisionAuthorStore = create<RevisionAuthorOverride>((set) => ({
  override: null,
  setOverride: (name) => set({ override: name }),
}));

/** 去首尾空白、限长；空串视为恢复默认。 */
export function normalizeRevisionAuthor(name: string): string | null {
  const trimmed = name.trim().slice(0, DOCX_REVISION_AUTHOR_MAX_LENGTH);
  return trimmed ? trimmed : null;
}

export function useDocxRevisionAuthor() {
  const { t } = useTranslation("editor");
  const profile = useAuthStore((s) => s.profile);
  const username = useAuthStore((s) => s.username);
  const override = useDocxRevisionAuthorStore((s) => s.override);
  const setOverride = useDocxRevisionAuthorStore((s) => s.setOverride);
  const defaultAuthor = selfDisplayName(profile, username) || t("office.docx.review.unknownAuthor");
  return {
    author: override ?? defaultAuthor,
    defaultAuthor,
    setAuthor: (name: string) => setOverride(normalizeRevisionAuthor(name)),
  };
}
