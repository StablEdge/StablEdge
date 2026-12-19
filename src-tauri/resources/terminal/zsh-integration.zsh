# StablEdge zsh Shell Integration（仅 macOS 用户终端）。
#
# 宿主把它编进二进制（include_str!），每次起终端写到临时 ZDOTDIR 的 .zshrc 末尾，
# 在用户自己的 ~/.zshrc 之后执行。行为与 bash-integration.sh 的 strict 分支一致：
# - 工作目录：宿主放在 STABLEDGE_TERMINAL_CWD 里，这里静默切换，不往 PTY 写 `cd` 行（M7）。
# - 历史预加载：STABLEDGE_TERMINAL_HISTORY_B64（每行一条 base64），推迟到首个提示符时
#   用 `print -s` 写入——zsh 在 .zshrc 之后才读 HISTFILE，提前写会排在文件历史前面。
# - 标记：首个提示符不发；之后每次回到提示符发 D（退出码）；真的跑过命令（preexec 触发）
#   才先发 E（命令文本 base64）。空回车、重复命令也都会发 D，wait 不会耗到超时。

if [[ -n "${STABLEDGE_TERMINAL_CWD+set}" ]]; then
  [[ -n "$STABLEDGE_TERMINAL_CWD" ]] && builtin cd -- "$STABLEDGE_TERMINAL_CWD" 2>/dev/null
  unset STABLEDGE_TERMINAL_CWD
fi

typeset -g __stabledge_history_seed="${STABLEDGE_TERMINAL_HISTORY_B64:-}"
unset STABLEDGE_TERMINAL_HISTORY_B64
typeset -g __stabledge_prompt_seen=
typeset -g __stabledge_has_command=
typeset -g __stabledge_command=
typeset -g __stabledge_shell_pid=$$

__stabledge_preexec() {
  __stabledge_command="$1"
  __stabledge_has_command=1
}

__stabledge_precmd() {
  local __stabledge_code=$?
  # 嵌套 / 子 shell 不发标记（precmd 本就只在交互 shell 回到提示符时执行，这里再兜底）。
  if [[ "$$" != "$__stabledge_shell_pid" ]] || (( ${ZSH_SUBSHELL:-0} )); then
    return $__stabledge_code
  fi
  if [[ -z "$__stabledge_prompt_seen" ]]; then
    __stabledge_prompt_seen=1
    if [[ -n "$__stabledge_history_seed" ]]; then
      local __stabledge_item __stabledge_text
      for __stabledge_item in ${(f)__stabledge_history_seed}; do
        [[ -z "$__stabledge_item" ]] && continue
        __stabledge_text="$(builtin print -rn -- "$__stabledge_item" | base64 -D 2>/dev/null)" ||
          __stabledge_text="$(builtin print -rn -- "$__stabledge_item" | base64 --decode 2>/dev/null)"
        [[ -n "$__stabledge_text" ]] && builtin print -s -r -- "$__stabledge_text"
      done
      __stabledge_history_seed=
    fi
    return $__stabledge_code
  fi
  if [[ -n "$__stabledge_has_command" ]]; then
    local __stabledge_encoded
    __stabledge_encoded="$(builtin print -rn -- "$__stabledge_command" | base64 | tr -d '\r\n')"
    builtin printf '\033]633;E;stabledge;%s\a' "$__stabledge_encoded"
    __stabledge_has_command=
    __stabledge_command=
  fi
  builtin printf '\033]633;D;stabledge;%s\a' "$__stabledge_code"
  return $__stabledge_code
}

# precmd 放在最前：之后的主题 / 框架钩子（p10k、oh-my-zsh 等）可能改掉 $?。
typeset -ga precmd_functions preexec_functions
precmd_functions=(__stabledge_precmd ${precmd_functions:#__stabledge_precmd})
preexec_functions=(${preexec_functions:#__stabledge_preexec} __stabledge_preexec)
