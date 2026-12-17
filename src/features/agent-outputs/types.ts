export type ArtifactSource = "generated" | "found" | "modified" | "reference" | "subagent_report";

/** 供聊天卡片与全局产物列表共同消费的前端领域模型。 */
export interface ArtifactItem {
  id?: string;
  fileName: string;
  storedPath: string;
  fileSize: number;
  mimeType?: string;
  threadId?: string;
  turnId?: string;
  title?: string;
  description?: string;
  source?: ArtifactSource | string;
  primary?: boolean;
  createdAt?: number;
}

export interface ArtifactCardLabels {
  openWorkspace: string;
  openFile: string;
  revealFolder: string;
  saveAs: string;
  install: string;
  saveToProject: string;
  source: Record<ArtifactSource | "default", string>;
}
