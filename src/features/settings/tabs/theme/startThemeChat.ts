/**
 * 主题页「用对话制作主题」：新建一条对话，把内置技能 theme-creator 的默认提示词填进输入框
 * （不自动发送，用户可以先补充想要的风格），再切回对话页。
 *
 * 提示词按界面语言取技能 `agents/stabledge.yaml` 的 `default_prompt`；sidecar 没起来或没拿到时
 * 用设置页文案里的回退句。Agent 只负责做包和打开导入预览，应用与退回仍由用户在主题页操作。
 */
import { useChatStore } from "../../../../stores/chatStore";
import { useWorkspaceStore } from "../../../../stores/workspaceStore";
import { queueComposerInsert } from "../../../chat/composerInsert";
import { fetchSkillPresentations } from "../../../skills/skillPresentation";

export const THEME_SKILL_NAME = "theme-creator";

export async function themeSkillPrompt(locale: string, fallback: string): Promise<string> {
  try {
    const presentations = await fetchSkillPresentations(locale);
    const prompt = presentations.get(THEME_SKILL_NAME)?.default_prompt.trim();
    return prompt ? prompt : fallback;
  } catch {
    return fallback;
  }
}

export async function startThemeChat(input: {
  locale: string;
  fallbackPrompt: string;
  showChat: () => void;
}): Promise<string> {
  const prompt = await themeSkillPrompt(input.locale, input.fallbackPrompt);
  const workspaceUuid = useWorkspaceStore.getState().state?.active_workspace?.uuid ?? null;
  const threadId = useChatStore.getState().createThread(workspaceUuid);
  queueComposerInsert(threadId, prompt);
  input.showChat();
  return threadId;
}
