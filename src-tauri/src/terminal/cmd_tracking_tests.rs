use super::*;

const B: &str = BEGIN_TOKEN;
const D: &str = DONE_TOKEN;
const PROMPT: &[u8] = b"\x1b]633;A;stabledge\x1b\\C:\\w>";

fn wrap(input: &str) -> (String, usize) {
    let wrapped = wrap_commands(input);
    (wrapped.text, wrapped.prompts)
}

#[test]
fn single_lines_get_both_tokens() {
    assert_eq!(wrap("dir\n"), (format!("{B}dir{D}\n"), 1));
    assert_eq!(
        wrap("a && b || c | findstr x & d\n"),
        (format!("{B}a && b || c | findstr x & d{D}\n"), 1)
    );
    assert_eq!(
        wrap("echo 50% \"q & x\"\n"),
        (format!("{B}echo 50% \"q & x\"{D}\n"), 1)
    );
    assert_eq!(
        wrap("echo hi>out.txt\n"),
        (format!("{B}echo hi>out.txt{D}\n"), 1)
    );
}

#[test]
fn unterminated_tail_is_left_alone() {
    assert_eq!(wrap("dir"), ("dir".to_string(), 0));
    assert_eq!(wrap("dir\nec"), (format!("{B}dir{D}\nec"), 1));
}

#[test]
fn multi_line_input_gets_prefix_per_command_and_one_suffix() {
    assert_eq!(
        wrap("cmd /c exit 2\r\necho second\r\n"),
        (format!("{B}cmd /c exit 2\n{B}echo second{D}\n"), 2)
    );
    assert_eq!(wrap("\n\ndir\n\n"), (format!("\n\n{B}dir{D}\n\n"), 4));
}

#[test]
fn blocks_and_continuations_end_with_one_suffix() {
    assert_eq!(
        wrap("if 1==1 (\necho a\n)\n"),
        (format!("{B}if 1==1 (\necho a\n){D}\n"), 1)
    );
    assert_eq!(
        wrap("echo one ^\ntwo\n"),
        (format!("{B}echo one ^\ntwo{D}\n"), 1)
    );
    // 块没收尾 / 续行没结束：不接后缀，交给提示符兜底。
    assert_eq!(wrap("if 1==1 (\n"), (format!("{B}if 1==1 (\n"), 1));
    assert_eq!(wrap("echo cont ^\n"), (format!("{B}echo cont ^\n"), 1));
    // 引号里的括号和 ^ 不算。
    assert_eq!(wrap("echo \"(^\"\n"), (format!("{B}echo \"(^\"{D}\n"), 1));
}

#[test]
fn lines_that_would_break_get_no_suffix() {
    assert_eq!(wrap("echo \"odd\n"), (format!("{B}echo \"odd\n"), 1));
    assert_eq!(wrap("dir &\n"), (format!("{B}dir &\n"), 1));
    assert_eq!(wrap("type x >\n"), (format!("{B}type x >\n"), 1));
    assert_eq!(
        wrap("for %i in (a b) do @echo %i\n"),
        (format!("{B}for %i in (a b) do @echo %i\n"), 1)
    );
    assert_eq!(
        wrap("@FOR /L %i in (1,1,2) do echo %i\n"),
        (format!("{B}@FOR /L %i in (1,1,2) do echo %i\n"), 1)
    );
    // forfiles 之类不是 for。
    assert_eq!(wrap("format_it\n"), (format!("{B}format_it{D}\n"), 1));
    // 标签行与已经带记号的行不重复加。
    assert_eq!(wrap(":label\n"), (":label\n".to_string(), 1));
    assert_eq!(wrap(&format!("{B}dir{D}\n")), (format!("{B}dir{D}\n"), 1));
}

#[test]
fn begin_resets_the_saved_code_to_something_unparsable() {
    // 后缀里记码那步被打掉时，标记带的是 `-`（解析失败，走兜底），不是上一条的旧码。
    assert!(BEGIN_VALUE.starts_with("set \"__SE_RC=-\"& (call )& "));
    assert!(DONE_VALUE.contains("call set __SE_RC=%ERRORLEVEL%"));
    let stale = b"\x1b]633;D;stabledge;-;exact\x07";
    assert!(super::super::command_marker::last_command_done(stale).is_none());
}

#[test]
fn tokens_are_removed_from_agent_text() {
    let echoed = format!("C:\\w>{B}echo hi{D}\r\nhi");
    assert_eq!(strip_tokens(&echoed), "C:\\w>echo hi\r\nhi");
    assert_eq!(strip_tokens("100% %__SE_X%"), "100% %__SE_X%");
}

#[test]
fn short_tokens_are_stripped_from_echo() {
    assert_eq!((B, D), ("%__SE_B%", "%__SE_D%"));
    let echoed = format!("C:\\w>{B}cmd /c exit 2\r\nC:\\w>{B}echo second{D}\r\nsecond");
    assert_eq!(
        strip_tokens(&echoed),
        "C:\\w>cmd /c exit 2\r\nC:\\w>echo second\r\nsecond"
    );
}

#[test]
fn legacy_long_tokens_are_still_stripped() {
    let old = "C:\\w>%__SE_BEGIN%echo hi%__SE_DONE%\r\nhi";
    assert_eq!(strip_tokens(old), "C:\\w>echo hi\r\nhi");
    let mixed = format!("{LEGACY_BEGIN_TOKEN}a{LEGACY_DONE_TOKEN} {B}b{D}");
    assert_eq!(strip_tokens(&mixed), "a b");
}

#[test]
fn look_alike_text_is_not_stripped() {
    for text in [
        "%__SE_BX%",
        "%__SE_DX%",
        "%__SE_BEGINX%",
        "%__SE_B",
        "__SE_D%",
        "%__SE_RC%",
    ] {
        assert_eq!(strip_tokens(text), text);
    }
}

fn push(state: &mut SessionState, bytes: &[u8]) {
    state.buffer.extend_from_slice(bytes);
    state.cursor += bytes.len() as u64;
    state.note_cmd_prompts(bytes.len());
}

#[test]
fn prompt_without_marker_finishes_with_no_code() {
    let mut state = SessionState::new_running();
    push(&mut state, PROMPT);
    assert_eq!(
        state.prepare_cmd_input("rem hi\n"),
        format!("{B}rem hi{D}\n")
    );
    state.note_write("rem hi\n", true);
    assert!(!state.command_finished());
    push(&mut state, b"rem hi\r\n\r\n");
    push(&mut state, PROMPT);
    assert!(state.command_finished());
    let done = state.finished_command().expect("done");
    assert_eq!(done.code, None, "never guess 0");
}

#[test]
fn marker_wins_and_its_trailing_prompt_is_not_counted_twice() {
    let mut state = SessionState::new_running();
    push(&mut state, PROMPT);
    state.prepare_cmd_input("cmd /c exit 3\n");
    state.note_write("cmd /c exit 3\n", true);
    state.command_done_cursor = state.cursor + 1;
    state.command_exit_code = Some(3);
    push(&mut state, b"\x1b]633;D;stabledge;3;exact\x07");
    // 标记到了、提示符还没到时 agent 又写了一条：在路上的那个提示符要多等一个。
    state.prepare_cmd_input("rem x\n");
    assert_eq!(state.cmd_prompts_pending, 2);
    state.note_write("rem x\n", true);
    push(&mut state, PROMPT);
    assert!(!state.command_finished(), "stale prompt belongs to exit 3");
    push(&mut state, PROMPT);
    assert_eq!(state.finished_command().expect("done").code, None);
}

#[test]
fn startup_prompt_is_counted_for_the_initial_command() {
    let mut state = SessionState::new_running();
    state.prepare_cmd_input("if 1==2 echo no\n");
    assert_eq!(state.cmd_prompts_pending, 2);
    state.note_write("if 1==2 echo no\n", true);
    push(&mut state, PROMPT);
    assert!(!state.command_finished());
    push(&mut state, b"\r\n");
    push(&mut state, PROMPT);
    assert!(state.command_finished());
}

#[test]
fn input_for_a_running_program_is_sent_as_is() {
    let mut state = SessionState::new_running();
    push(&mut state, PROMPT);
    state.prepare_cmd_input("set /p A=Name? \n");
    state.note_write("set /p A=Name? \n", true);
    push(&mut state, b"Name? ");
    assert_eq!(state.prepare_cmd_input("bob\n"), "bob\n");
    assert_eq!(state.cmd_prompts_pending, 1);
}

#[test]
fn prompt_marker_split_across_chunks_is_seen_once() {
    let mut state = SessionState::new_running();
    push(&mut state, PROMPT);
    state.prepare_cmd_input("rem a\n");
    state.note_write("rem a\n", true);
    let (head, tail) = PROMPT.split_at(7);
    push(&mut state, head);
    assert!(!state.command_finished());
    push(&mut state, tail);
    assert!(state.command_finished());
    push(&mut state, b"");
    assert_eq!(state.cmd_prompts_pending, 0);
}
