if [ -f "$HOME/.bash_profile" ]; then
  . "$HOME/.bash_profile"
elif [ -f "$HOME/.bashrc" ]; then
  . "$HOME/.bashrc"
fi

# 宿主不想让这个终端的命令进用户的历史文件时设这个变量：HISTFILE 没设，bash 启动时不读、退出时不写。
# 历史既然只留在这个终端的内存里，用户启动文件里「哪些命令不记」的设置也一并去掉：下面靠历史编号变没变
# 来报命令结束，不进历史的命令（HISTCONTROL 忽略连着重复的和空格开头的，HISTIGNORE 按模式忽略，
# HISTSIZE=0 全不记）跑完了也不报，等它结束的一方会一直等到超时。
if [ -n "${STABLEDGE_TERMINAL_HISTORY_FILE_OFF:-}" ]; then
  unset HISTFILE HISTCONTROL HISTIGNORE HISTSIZE
fi
unset STABLEDGE_TERMINAL_HISTORY_FILE_OFF

# 预载留到第一个提示符之前做，不在这里做：bash 读完这个文件才读用户的历史文件，这里先 history -s 的话
# 它就不读了，退出时还会把预载的命令当成本次敲的，追加进用户的历史文件。
__stabledge_history_seed="${STABLEDGE_TERMINAL_HISTORY_B64:-}"
unset STABLEDGE_TERMINAL_HISTORY_B64

__stabledge_preload_history() {
  local __stabledge_item __stabledge_command
  while IFS= read -r __stabledge_item; do
    [ -z "$__stabledge_item" ] && continue
    __stabledge_command="$(printf '%s' "$__stabledge_item" | base64 --decode 2>/dev/null)" ||
      __stabledge_command="$(printf '%s' "$__stabledge_item" | base64 -D 2>/dev/null)"
    [ -n "$__stabledge_command" ] && history -s "$__stabledge_command"
  done <<< "$__stabledge_history_seed"
  # 预载的命令只留在内存里：让 bash 把它们算作已经写过文件的，退出时只追加本次真正敲的命令。
  history -a /dev/null
}

# 宿主（macOS / Linux）把工作目录放在环境变量里，由这里静默切换：若改成往 PTY 写一行
# `cd "<cwd>"`，这一行本身就是一条「命令」，它的结束标记会让 agent 的
# wait(until=command_done) 在真正的命令还没跑完时就返回（M7）。放在 profile 之后，
# 也覆盖 profile 里自行 cd 的情况。Windows 宿主不设此变量，仍走 PTY `cd`，下面的
# 标记逻辑也保持原样（__stabledge_strict 为空）。
__stabledge_strict=
if [ -n "${STABLEDGE_TERMINAL_CWD+set}" ]; then
  __stabledge_strict=1
  [ -n "$STABLEDGE_TERMINAL_CWD" ] && builtin cd -- "$STABLEDGE_TERMINAL_CWD" 2>/dev/null
  unset STABLEDGE_TERMINAL_CWD
fi

# 以下为 strict（macOS / Linux 宿主）行为：
# 首个提示符对应的是 rcfile 本身，不是用户命令：只记下历史号，不发标记（与 PowerShell
# 集成同口径）。否则 ~/.bash_history 的最后一条会被当成「刚跑完的命令」上报。
# 之后每回到一次提示符都发 D：命令确实跑完了。不能只在历史号变化时才发——
# HISTCONTROL=ignoredups/ignorespace（很多 profile 默认开）下重复命令或空格开头的命令
# 不进历史，D 永远不来，wait 只能耗到超时。E（命令文本，前端据此记历史）仍只在
# 历史号变化时发；前端收到不带 E 的 D 会忽略，不会多记历史。
# 子 shell / 管道 / `sh -c` / 脚本里的 npm 等子进程不会发标记：PROMPT_COMMAND 只在
# 交互 shell 回到提示符时执行，函数不 export；再用 $$ 兜底，嵌套 shell 即使继承了
# PROMPT_COMMAND 文本也不会出标记。
__stabledge_last_history_number=
__stabledge_prompt_seen=
__stabledge_shell_pid=$$
__stabledge_prompt_command() {
  local __stabledge_code=$?
  local __stabledge_entry __stabledge_number __stabledge_command __stabledge_encoded
  if [ -n "$__stabledge_strict" ] &&
    { [ "$$" != "$__stabledge_shell_pid" ] || [ "${BASH_SUBSHELL:-0}" != 0 ]; }; then
    return "$__stabledge_code"
  fi
  if [ -n "$__stabledge_history_seed" ]; then
    __stabledge_preload_history
    __stabledge_history_seed=
  fi
  __stabledge_entry="$(HISTTIMEFORMAT= builtin history 1)"
  __stabledge_number="${__stabledge_entry%%[![:space:][:digit:]]*}"
  if [ -n "$__stabledge_strict" ] && [ -z "$__stabledge_prompt_seen" ]; then
    __stabledge_prompt_seen=1
    __stabledge_last_history_number="$__stabledge_number"
    return "$__stabledge_code"
  fi
  if [ -n "$__stabledge_entry" ] &&
    [ "$__stabledge_number" != "$__stabledge_last_history_number" ]; then
    __stabledge_last_history_number="$__stabledge_number"
    __stabledge_command="${__stabledge_entry#"$__stabledge_number"}"
    __stabledge_command="${__stabledge_command#"${__stabledge_command%%[![:space:]]*}"}"
    __stabledge_encoded="$(printf '%s' "$__stabledge_command" | base64 | tr -d '\r\n')"
    printf '\033]633;E;stabledge;%s\a' "$__stabledge_encoded"
    [ -z "$__stabledge_strict" ] && printf '\033]633;D;stabledge;%s\a' "$__stabledge_code"
  fi
  [ -n "$__stabledge_strict" ] && printf '\033]633;D;stabledge;%s\a' "$__stabledge_code"
  return "$__stabledge_code"
}

case ";${PROMPT_COMMAND:-};" in
  *";__stabledge_prompt_command;"*) ;;
  *) PROMPT_COMMAND="__stabledge_prompt_command${PROMPT_COMMAND:+;$PROMPT_COMMAND}" ;;
esac
