/**
 * 远端附件文本 → 标准 `<file:...>` 附件标签（纯函数，不依赖组件）。
 * 用户消息渲染与媒体查看器的整段对话取图共用；放在组件模块外，避免查看器经组件模块形成循环依赖。
 */
const REMOTE_ATTACHMENT_RE = /\[对方发来(?:图片|文件)：(.+?)（已存到本机：(.+?)）\]/g;

function markerField(value: string): string {
  // `<file:id|name|path>` 是现有消息协议；Windows 路径本身禁止这些字符，但对方提供的展示名
  // 未必禁止，所以展示名仍需清洗，避免一个文件把后面的整条消息吞进 marker。
  return value.replace(/[|<>]/g, "_");
}

/** 兼容已落库的远端附件文本，让历史消息无需迁移 DB 也能立即显示成标准附件标签。 */
export function normalizeRemoteAttachmentMarkers(text: string): string {
  return text.replace(
    REMOTE_ATTACHMENT_RE,
    (_whole: string, rawName: string, rawPath: string, offset: number) => {
      const name = markerField(rawName.trim());
      const path = markerField(rawPath.trim());
      const storedName = path.split(/[\\/]/).pop() || name;
      const id = markerField(`remote-${offset}-${storedName}`);
      return `<file:${id}|${name}|${path}>`;
    },
  );
}
