// 插件开发手册一致性检查的显式豁免。每条都要写清为什么、依据在哪；不再需要时检查会报
// 「豁免过期」，删掉即可。不要用放宽匹配代替在这里登记。

/**
 * R2：注册表里有、但插件作者永远收不到的错误码。只收宿主内部码，能写进手册帮到作者的码
 * 一律写进手册而不是放这里。
 */
export const ERROR_CODE_EXEMPTIONS = Object.freeze([
  Object.freeze({
    code: "PLUGIN_WORKER_REQUEST_FAILED",
    reason:
      "只登记在桥注册表（plugin/protocol/v2/workspace-bridge.registry.json:107），宿主与前端没有任何" +
      "发出点：全仓只命中生成物 src/generated/pluginWorkspaceProtocol.ts:94、" +
      "src-tauri/src/plugin/generated_workspace_protocol.rs:100、" +
      "python/app/plugins/generated_workspace_protocol.py:95。",
  }),
]);

/** R4：反例豁免只在本行或同一段落紧挨的上文写着否定语时生效，正面写法照样判红。 */
export const NEGATION_CONTEXT = /不存在|不要|不得|禁止|臆造|没有|不可/;

/** R4：手册为防臆造而点名列出的不存在方法（SDK 里 storage 只有 get/set/delete/getUsage/blob.*）。 */
export const SDK_COUNTEREXAMPLES = Object.freeze([
  Object.freeze({
    path: "storage.blob.get",
    reason: "反例：plugin/sdk/workspace.ts:418-424 的 storage.blob 只有 put/delete/list/resolve。",
  }),
  Object.freeze({
    path: "storage.blob.text",
    reason: "反例：同上，读 Blob 内容要 fetch(ref.src)。",
  }),
  Object.freeze({
    path: "storage.getBlob",
    reason: "反例：plugin/sdk/workspace.ts:413-425 的 storage 下没有 getBlob。",
  }),
]);
