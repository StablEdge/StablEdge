/** 飞书「权限管理 → 批量导入/导出权限」可直接粘贴的官方结构。 */
export const LARK_PERMISSION_SCOPES = [
  "im:chat.access_event.bot_p2p_chat:read",
  "im:message",
  "im:message.group_at_msg:readonly",
  "im:message.p2p_msg:readonly",
  "im:message:send_as_bot",
  "im:resource",
] as const;

export const LARK_PERMISSION_IMPORT_JSON = JSON.stringify(
  {
    scopes: {
      tenant: LARK_PERMISSION_SCOPES,
      user: [],
    },
  },
  null,
  2,
);
