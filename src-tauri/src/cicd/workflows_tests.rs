use super::*;
use crate::cicd::lint;

const GH_DISPATCH: &str = r#"
name: Build
on:
  push:
    branches: [main]
  workflow_dispatch:
    inputs:
      target:
        description: Platform
        type: choice
        options: [mac, win]
        default: mac
      sign:
        type: boolean
        required: true
jobs:
  build:
    strategy:
      matrix:
        os: [macos-14, windows-latest]
    runs-on: ${{ matrix.os }}
    steps:
      - run: echo ${{ secrets.SIGN_KEY }}
"#;

#[test]
fn github_dispatch_inputs_and_costly_runner() {
    let wf = parse_github(".github/workflows/build.yml", GH_DISPATCH);
    assert_eq!(wf.id, "build.yml");
    assert_eq!(wf.name, "Build");
    assert!(wf.dispatchable);
    assert!(wf.costly);
    assert_eq!(wf.inputs.len(), 2);
    let target = &wf.inputs[0];
    assert_eq!(target.kind, CicdInputKind::Choice);
    assert_eq!(target.options, vec!["mac", "win"]);
    assert_eq!(target.default.as_deref(), Some("mac"));
    assert_eq!(wf.inputs[1].kind, CicdInputKind::Boolean);
    assert!(wf.inputs[1].required);
    // push 限定了分支 → 不提示密钥风险
    assert!(wf.lint.is_empty());
}

#[test]
fn github_on_forms() {
    let list = parse_github(
        "a.yml",
        "on: [push, workflow_dispatch]\njobs:\n  t:\n    runs-on: ubuntu-latest\n",
    );
    assert!(list.dispatchable);
    assert!(!list.costly);
    let string = parse_github(
        "b.yml",
        "on: push\njobs:\n  t:\n    runs-on: ubuntu-latest\n",
    );
    assert!(!string.dispatchable);
}

#[test]
fn github_syntax_error_has_line() {
    let wf = parse_github("bad.yml", "on: push\njobs:\n  t: [\n");
    assert_eq!(wf.lint.len(), 1);
    assert_eq!(wf.lint[0].kind, lint::KIND_YAML_SYNTAX);
    assert!(wf.lint[0].line.is_some());
    assert!(!wf.dispatchable);
}

#[test]
fn github_lint_secret_risks() {
    let text = "on:\n  push:\n  pull_request_target:\njobs:\n  t:\n    runs-on: x\n    steps:\n      - run: echo ${{ secrets.NPM }}\n";
    let wf = parse_github("r.yml", text);
    let kinds: Vec<&str> = wf.lint.iter().map(|i| i.kind.as_str()).collect();
    assert!(kinds.contains(&lint::KIND_PULL_REQUEST_TARGET));
    assert!(kinds.contains(&lint::KIND_SECRETS_ANY_BRANCH));
    let only_auto = "on: push\njobs:\n  t:\n    runs-on: x\n    steps:\n      - run: echo ${{ secrets.GITHUB_TOKEN }}\n";
    assert!(parse_github("s.yml", only_auto).lint.is_empty());
    let empty = parse_github("e.yml", "on: push\n");
    assert_eq!(empty.lint[0].kind, lint::KIND_NO_JOBS);
}

#[test]
fn gitlab_spec_inputs_and_jobs() {
    let text = "spec:\n  inputs:\n    target:\n      options: [mac, win]\n      default: mac\n---\nstages: [build]\n.tpl:\n  script: x\nbuild_mac:\n  stage: build\n  tags: [saas-macos-medium-m1]\n  script: make\n";
    let wf = parse_gitlab(".gitlab-ci.yml", text);
    assert!(wf.spec_inputs);
    assert!(wf.dispatchable);
    assert!(wf.costly);
    assert_eq!(wf.inputs[0].kind, CicdInputKind::Choice);
    assert!(wf.lint.is_empty());
}

#[test]
fn gitlab_prefilled_variables_need_description() {
    let text = "variables:\n  PLAIN: x\n  TARGET:\n    value: mac\n    description: Platform\n    options: [mac, win]\nbuild:\n  script: make\n";
    let wf = parse_gitlab(".gitlab-ci.yml", text);
    assert!(!wf.spec_inputs);
    assert_eq!(wf.inputs.len(), 1);
    assert_eq!(wf.inputs[0].name, "TARGET");
    assert_eq!(wf.inputs[0].default.as_deref(), Some("mac"));
    let empty = parse_gitlab(".gitlab-ci.yml", "stages: [a]\n");
    assert_eq!(empty.lint[0].kind, lint::KIND_NO_JOBS);
}

#[test]
fn discover_lists_local_files() {
    let dir = tempfile::tempdir().expect("tempdir");
    let wf = dir.path().join(".github/workflows");
    std::fs::create_dir_all(&wf).expect("mkdir");
    std::fs::write(wf.join("b.yaml"), "on: push").expect("write");
    std::fs::write(wf.join("a.yml"), "on: push").expect("write");
    std::fs::write(wf.join("notes.md"), "x").expect("write");
    assert_eq!(
        discover(dir.path(), ForgePlatform::Github),
        vec![".github/workflows/a.yml", ".github/workflows/b.yaml"]
    );
    assert!(discover(dir.path(), ForgePlatform::Gitlab).is_empty());
}
