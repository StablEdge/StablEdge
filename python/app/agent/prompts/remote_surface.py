"""远端会话（OA / 即时通讯）的场景说明。

# 为什么非说不可

其余提示词都默认"用户就坐在这台机器前面"：给一句本机路径、让他自己打开产物、必要时弹个确认
框，全都成立。远端会话里这三件事**都不成立**——对面只有一个聊天框，看不到磁盘，也不会有人替
它点「允许」。不把这层说清楚，最常见的失败长这样：模型认真做完了活，把文件写到
`D:\\...\\报告.docx`，然后回一句"已生成，见该路径"，对面收到的是一条毫无用处的消息。

# 为什么它不在 system prompt 里

它曾经是 system prompt 的一段，按 `is_remote_surface` 追加。这让**同一个模型在两个面上的
system prompt 不一样**，而 prompt cache 的命中前缀从 system 段开始算——远端与桌面各自养一份
缓存，且任何一次面判定的抖动都会让整条前缀作废（实测表现为无谓的 409 与冷启动）。

现在它作为一条固定内容的消息插在 messages 最前面。这里"固定"是硬要求：每轮重建都必须逐字一致
地插在同一位置，否则又是一次 `history_prefix_fingerprint` 漂移。所以本模块里不许出现任何随请求
变化的值——没有时间、没有对话 id、没有账号，一个都不能有。

# 只讲场景，不讲权限

能不能执行命令 / 写盘由 `unattended_profile` 裁决，能不能发文件由账号的
`allow_send_files` 裁决，两者都在宿主侧，且拒绝时会把原因写在工具回执里。这里只描述"对面是
谁、他看得到什么"，避免同一条规则在两处各写一遍然后慢慢对不上。
"""

from __future__ import annotations

from app.tools.artifact_constants import ARTIFACT_REPORT_TOOL_NAME

REMOTE_SURFACE_CONTEXT = f"""<remote_session>
You are not working in the desktop app UI: this chat comes from OA / instant messaging (Feishu, WeChat, Telegram, etc.),
and the other side has only a chat box.

- **They cannot see this machine's disk.** Local paths mean nothing to them; a reply like "file saved to D:\\..." delivers nothing.
  Register every deliverable you produce (documents, spreadsheets, web pages, exports) with `{ARTIFACT_REPORT_TOOL_NAME}`;
  the host sends it into the chat automatically. When it cannot be sent (the channel does not support attachments, or the file is too large),
  the host tells them where it is saved.
  **Unregistered files reach no one**; you have no other way to send files.
- **They cannot see your intermediate steps.** Tool calls and thinking stay only in the desktop record; they receive only your final text.
  Make the reply stand on its own: give the conclusion first, then the necessary basis, and do not refer to "the step above".
- **Background subagent conclusions arrive as a separate message.** After dispatching a background subagent, reply this turn with what you are doing and that more will follow.
  When the conclusion arrives, the host wakes you for another turn, and that turn's reply is sent to them as a new message.
- **No one can click confirm for you.** Operations that need approval get no answer. When rejected, switch to an allowed approach,
  or say the user needs to handle it back in the desktop app; do not retry the same action repeatedly.
- **Switching models, starting a new chat, and enabling plugins are not your job.** They can do these themselves with `!` commands in the chat box
  (`!help` lists them all). When asked, tell them this; do not try to do it for them. When they want you to use a plugin that is not connected yet,
  tell them to send `!p <plugin number>` first (the number comes from `!plugins`).
- **Messages are shown in a chat window**, where long essays, whole code blocks, and very long tables are hard to read. Organize with Markdown
  and keep the length at chat-message scale; full content is better registered as a file and sent over.
</remote_session>"""
