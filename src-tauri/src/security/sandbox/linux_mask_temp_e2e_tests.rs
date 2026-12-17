//! 配真启动器的端到端用例：工作区包住本机应用目录（主目录当工作区就是这样）。本次调用的临时目录和 Skill
//! 快照都在应用目录里面：应用目录遮住以后它们还得照常能用，别的调用的临时目录得看不见。`#[ignore]`，
//! 前提和 `linux_e2e_tests.rs` 一样。
//!
//! 目录照正式的样子摆：
//!
//! ```text
//! <工作区>/.local/share/app/                          要护住（本机应用目录）
//! <工作区>/.local/share/app/sandbox-tmp/              要护住（调用临时目录的基目录）
//! <工作区>/.local/share/app/sandbox-tmp/call-other/   别的调用的临时目录
//! <工作区>/.local/share/app/sandbox-tmp/call-mine/    本次调用的临时目录（可写交进去）
//! <工作区>/.local/share/app/ss/skill/                 Skill 快照（只读交进去）
//! ```

use std::fs;
use std::path::{Path, PathBuf};

use super::{call_with_real_workspace, run};

const OTHER_CALL: &str = "other-call-secret\n";
const SKILL_FILE: &str = "skill-file\n";
/// 脚本按顺序做的事各打一行，见用例里的脚本。
const EXPECTED_STDOUT: &str =
    "other-unreadable\nsandbox-tmp\nss\ncall-mine\nown\nbase-unwritable\n\
     skill-file\nskill-unwritable\nunmovable\n";

fn make_dir(path: &Path) -> PathBuf {
    fs::create_dir_all(path).expect("建目录");
    path.to_path_buf()
}

#[tokio::test]
#[ignore = "需要已被 AppArmor 放行的启动器，见文件头"]
async fn workspace_around_the_app_directory_keeps_own_temp_and_hides_other_calls() {
    let (mut call, workspace) = call_with_real_workspace();
    let app = workspace.join(".local/share/app");
    let base = make_dir(&app.join("sandbox-tmp"));
    let other = make_dir(&base.join("call-other"));
    let mine = make_dir(&base.join("call-mine"));
    let skill = make_dir(&app.join("ss/skill"));
    fs::write(other.join("secret.txt"), OTHER_CALL).expect("写文件");
    fs::write(skill.join("tool.txt"), SKILL_FILE).expect("写文件");
    call.policy.temp_root = mine.clone();
    call.policy.readonly_roots = vec![skill.clone()];

    let script = format!(
        "cat {other}/secret.txt 2>/dev/null || echo other-unreadable; \
         ls -A {app}; ls -A {base}; \
         echo own > {mine}/own.txt && cat {mine}/own.txt; \
         echo x 2>/dev/null > {base}/planted || echo base-unwritable; \
         cat {skill}/tool.txt; \
         echo x 2>/dev/null > {skill}/planted || echo skill-unwritable; \
         mv .local .local-moved 2>/dev/null || echo unmovable",
        other = other.display(),
        app = app.display(),
        base = base.display(),
        mine = mine.display(),
        skill = skill.display(),
    );
    let output = run(&call, vec![app.clone(), base.clone()], &script).await;
    assert_eq!(output.exit_code, 0, "stderr: {}", output.stderr);
    assert_eq!(output.stdout, EXPECTED_STDOUT);

    let secret = fs::read_to_string(other.join("secret.txt")).expect("文件还在");
    assert_eq!(secret, OTHER_CALL);
    assert!(!base.join("planted").exists(), "基目录里不得出现新文件");
    assert!(!skill.join("planted").exists(), "快照里不得出现新文件");
    let own = fs::read_to_string(mine.join("own.txt")).expect("临时目录里写的文件落在磁盘上");
    assert_eq!(own, "own\n");
    assert!(workspace.join(".local").is_dir());
    assert!(!workspace.join(".local-moved").exists());
}
