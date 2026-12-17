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

__stabledge_last_history_number=
__stabledge_prompt_command() {
  local __stabledge_code=$?
  local __stabledge_entry __stabledge_number __stabledge_command __stabledge_encoded
  if [ -n "$__stabledge_history_seed" ]; then
    __stabledge_preload_history
    __stabledge_history_seed=
  fi
  __stabledge_entry="$(HISTTIMEFORMAT= builtin history 1)"
  __stabledge_number="${__stabledge_entry%%[![:space:][:digit:]]*}"
  if [ -n "$__stabledge_entry" ] &&
    [ "$__stabledge_number" != "$__stabledge_last_history_number" ]; then
    __stabledge_last_history_number="$__stabledge_number"
    __stabledge_command="${__stabledge_entry#"$__stabledge_number"}"
    __stabledge_command="${__stabledge_command#"${__stabledge_command%%[![:space:]]*}"}"
    __stabledge_encoded="$(printf '%s' "$__stabledge_command" | base64 | tr -d '\r\n')"
    printf '\033]633;E;stabledge;%s\a\033]633;D;stabledge;%s\a' \
      "$__stabledge_encoded" "$__stabledge_code"
  fi
}

case ";${PROMPT_COMMAND:-};" in
  *";__stabledge_prompt_command;"*) ;;
  *) PROMPT_COMMAND="__stabledge_prompt_command${PROMPT_COMMAND:+;$PROMPT_COMMAND}" ;;
esac
