/**
 * CI/CD 界面里「去别处」的动作：打开本地文件 / 运行详情标签、交给 Agent、打开连接向导连账号。
 *
 * 状态栏弹层在所有一级页面都可见，结果却都落在对话工作区，所以统一请求回到对话页；
 * 已经在对话页时这个请求不起作用。
 */
import type {
  CicdProject,
  CicdRun,
  ConnectCapabilityKind,
  GitAssistRequest,
} from "../../generated/commands";
import { requestChatPage } from "../../stores/chatPageRequestStore";
import { useEditorStore } from "../../stores/editorStore";
import { openConnectWizard } from "../connect-hub/wizard/connectWizardStore";
import { handToAgent, type AssistTarget } from "../git-actions/gitAssist";
import { useGitActionsStore } from "../git-actions/gitActionsStore";
import { errorNotice } from "../git-actions/gitActionsNotice";
import { openCicdRunTab } from "./cicdRunTab";
import { useCicdStore } from "./cicdStore";

/** 连接向导按这项能力开：选平台时只列能看构建的平台。 */
const CI_CAPABILITY: ConnectCapabilityKind = "ci";

export function revealInEditor(path: string, line: number): void {
  useEditorStore.getState().revealRange(path, line, line);
  requestChatPage(true);
}

export function openRunInEditor(root: string, run: Pick<CicdRun, "id" | "name" | "number">): void {
  openCicdRunTab(root, run);
  requestChatPage(true);
}

/** 把 CI 失败交给 Agent；送达后回到对话页，失败时在 Git 状态栏给提示。 */
export function assistCiFailure(
  root: string,
  request: Omit<GitAssistRequest, "scenario">,
  target: AssistTarget,
): void {
  handToAgent(root, { ...request, scenario: "ci_failed" }, target)
    .then(() => requestChatPage(false))
    .catch((error: unknown) => useGitActionsStore.setState({ notice: errorNotice(error) }));
}

/**
 * 项目还没连账号：打开连接向导，平台和服务器地址按项目的远端带上（自建 GitLab 不用再填一遍地址）。
 * 连上后重读这个项目的对齐状态，徽标随之更新。`root` 要和弹层用的是同一个。
 */
export function connectProjectAccount(
  root: string,
  project: Pick<CicdProject, "platform" | "host">,
): void {
  openConnectWizard({
    platform: project.platform ?? undefined,
    capability: CI_CAPABILITY,
    hostHint: project.host ?? undefined,
    returnTo: () => void useCicdStore.getState().loadProject(root),
  });
}
