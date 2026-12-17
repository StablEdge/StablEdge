/**
 * 新建项目弹窗的提交、校验与键盘（设计稿 §2）：
 * - 提交时才校验：缺什么就给那个字段报错，焦点跳到第一个出错的字段；改正后错误立刻消失。
 * - 焦点在名称框或卡片空白处时 Enter = 主按钮（有「创建并开始对话」时是它，否则「创建项目」）；
 *   焦点在按钮、下拉、其他输入框上时不接管，Enter / 空格照常按那个控件本身。
 * - 输入法组字时的 Enter 只是上屏，不提交。
 */
import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { IME_PROCESS_KEY_CODE } from "../../../features/ime-anchor/constants";
import {
  PROJECT_CREATE_MODE,
  type ProjectCreateMode,
} from "../../../features/workspace-create/constants";
import type { ExistingProject } from "../../../features/workspace-create/existingProject";
import {
  firstInvalidField,
  NEW_PROJECT_FIELD,
  validateNewProject,
  visibleFieldErrors,
  type NewProjectDraft,
  type NewProjectField,
  type NewProjectFieldErrors,
} from "./newProjectModalModel";

const ENTER_KEY = "Enter";
/** 出错字段是一组控件（联调成员、远端目录浏览器）时，焦点落到其中第一个可聚焦的。 */
const FOCUSABLE_SELECTOR = "input, select, button";

export interface UseNewProjectSubmitArgs {
  draft: NewProjectDraft;
  saving: boolean;
  offerStartChat: boolean;
  /** 页脚在显示时才接管 Enter（SSH 来源在弹窗里新建连接时页脚收起，Enter 交给连接表单）。 */
  active: boolean;
  existingProject: ExistingProject | null;
  onSubmit: (mode: ProjectCreateMode) => void;
}

function focusField(element: HTMLElement | null): void {
  if (!element) return;
  const target = element.matches(FOCUSABLE_SELECTOR)
    ? element
    : element.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
  target?.focus();
}

export function useNewProjectSubmit({
  draft,
  saving,
  offerStartChat,
  active,
  existingProject,
  onSubmit,
}: UseNewProjectSubmitArgs) {
  const cardRef = useRef<HTMLDivElement>(null);
  const pickFolderRef = useRef<HTMLButtonElement>(null);
  const remotePathRef = useRef<HTMLDivElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);
  const membersRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const [flagged, setFlagged] = useState<NewProjectFieldErrors>({});
  const [submittingMode, setSubmittingMode] = useState<ProjectCreateMode | null>(null);
  const [dismissedExisting, setDismissedExisting] = useState<ExistingProject | null>(null);

  const primaryMode = offerStartChat ? PROJECT_CREATE_MODE.START_CHAT : PROJECT_CREATE_MODE.CREATE;
  const errors = visibleFieldErrors(flagged, validateNewProject(draft));
  const shownExisting =
    existingProject && existingProject !== dismissedExisting ? existingProject : null;

  const fieldRef = (field: NewProjectField): RefObject<HTMLElement | null> => {
    if (field === NEW_PROJECT_FIELD.PATH) {
      return draft.source === "local" ? pickFolderRef : remotePathRef;
    }
    if (field === NEW_PROJECT_FIELD.PROFILE) return profileRef;
    if (field === NEW_PROJECT_FIELD.MEMBERS) return membersRef;
    return nameRef;
  };

  // 打开时焦点放在卡片上：没点任何控件就按 Enter 也算「卡片空白处」。
  useEffect(() => {
    cardRef.current?.focus({ preventScroll: true });
  }, []);

  // 后端认出目录已是项目：焦点回到「选择文件夹」，方便换一个目录。
  useEffect(() => {
    if (shownExisting) pickFolderRef.current?.focus();
  }, [shownExisting]);

  const submit = (mode: ProjectCreateMode) => {
    if (saving) return;
    const live = validateNewProject(draft);
    setFlagged(live);
    const first = firstInvalidField(live);
    if (first) {
      focusField(fieldRef(first).current);
      return;
    }
    setSubmittingMode(mode);
    onSubmit(mode);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!active || saving || event.key !== ENTER_KEY) return;
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === IME_PROCESS_KEY_CODE) {
      return;
    }
    if (event.target !== cardRef.current && event.target !== nameRef.current) return;
    event.preventDefault();
    submit(primaryMode);
  };

  return {
    refs: { cardRef, pickFolderRef, remotePathRef, profileRef, membersRef, nameRef },
    errors,
    /** 后端报的「目录已是项目」；用户换了目录后收起，下次提交再按新结果显示。 */
    existingProject: shownExisting,
    /** 正在创建时被点的那个按钮；不在创建时为 null。 */
    savingMode: saving ? submittingMode : null,
    submit,
    handleKeyDown,
    /** 换来源页签时清掉上一页的字段错误。 */
    resetErrors: () => setFlagged({}),
    /** 选了新目录：收起「目录已是项目」。 */
    dismissExisting: () => setDismissedExisting(existingProject),
    /** 点「打开该项目」：之后的 saving 不属于任何一个提交按钮。 */
    openExisting: (open: (() => void) | undefined) => {
      setSubmittingMode(null);
      open?.();
    },
  };
}
