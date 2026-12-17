import type { ChannelKind } from "./channelCatalog";
import { LarkPermissionImport } from "./LarkPermissionImport";
import { SlackManifestImport } from "./SlackManifestImport";

/** 官方指引下方「可整块复制到开放平台后台」的模板：飞书权限 JSON、Slack 应用清单。 */
export function ChannelGuideTemplate({ kind }: { kind: ChannelKind }) {
  if (kind === "lark") return <LarkPermissionImport />;
  if (kind === "slack") return <SlackManifestImport />;
  return null;
}
