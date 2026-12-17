//! 设备级登录页主题 `<config_dir>/login-theme/`（`machine.login_theme`，方案 4.1）。
//! 登录前取不到账号，所以从账号主题里复制一份自包含的精简副本：只留 `login`、`splash`、
//! `brand.logo`、能进登录页的 token 和字体，资源一并复制，不引用账号目录。
//! 写入先建同级的 `login-theme.tmp-<随机>`，写完再整目录换上去。

use super::asset_refs::collect_refs;
use super::constants::{
    ASSETS_DIR, LOGIN_SOURCE_SCHEMA_VERSION, LOGIN_THEME_DIR, MANIFEST_FILE, SOURCE_FILE,
    STAGING_SUFFIX_HEX_LEN, TMP_SUFFIX,
};
use super::error::{ThemeError, ThemeResult};
use super::ids::random_hex;
use super::manifest::{Brand, ModeTokens, ThemeManifest, TokenMap, Typography};
use super::report::ThemeAssetInfo;
use super::store::{
    asset_path, find_asset, read_json, read_manifest, read_meta, read_range, theme_dir, write_json,
};
use super::token_spec::find_token;
use super::{active, codes};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::fs;
use std::path::{Path, PathBuf};

/// 换目录时旧副本的临时名后缀（`login-theme.old-<随机>`）。
const OLD_SUFFIX: &str = ".old";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LoginThemeMode {
    Official,
    FollowActive,
}

/// `"official" | "followActive" | { themeId }`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(untagged)]
pub enum LoginThemeSource {
    Mode(LoginThemeMode),
    #[serde(rename_all = "camelCase")]
    Theme {
        theme_id: String,
    },
}

/// `login-theme/source.json`（`ui_login_theme_state` 只读它）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SourceFile {
    schema_version: u32,
    pub(crate) source: LoginThemeSource,
    /// 副本来自哪个主题（`followActive` 时是设置那一刻的当前主题；当前是官方时为空）。
    pub(crate) theme_id: Option<String>,
    /// 设置者账号的不可逆标识（`user_root` 的 sha256），`followActive` 只跟这个账号刷新。
    account_key: String,
    pub(crate) set_at_ms: u64,
    #[serde(default)]
    assets: Vec<ThemeAssetInfo>,
}

/// `ui_login_theme_set` 的返回。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LoginThemeState {
    pub source: LoginThemeSource,
    pub theme_id: Option<String>,
    pub set_at_ms: Option<u64>,
}

/// `ui_login_theme_get` 的返回：精简 manifest 与资源清单，资源用 `ui_login_theme_asset_read` 读。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LoginThemePayload {
    pub theme_id: String,
    pub manifest: ThemeManifest,
    pub assets: Vec<ThemeAssetInfo>,
    pub set_at_ms: u64,
}

fn official_state() -> LoginThemeState {
    LoginThemeState {
        source: LoginThemeSource::Mode(LoginThemeMode::Official),
        theme_id: None,
        set_at_ms: None,
    }
}

/// 设置者账号的标识：`user_root` 路径的 sha256。
pub fn account_key(user_root: &Path) -> String {
    use sha2::{Digest, Sha256};
    super::ids::to_hex(&Sha256::digest(user_root.to_string_lossy().as_bytes()))
}

pub(crate) fn read_source(login_root: &Path) -> ThemeResult<Option<SourceFile>> {
    read_json(&login_root.join(SOURCE_FILE))
}

/// 登录页用的精简 manifest；资源引用已是哈希。
fn reduce(manifest: &ThemeManifest) -> ThemeManifest {
    let login_tokens = |map: &TokenMap| -> TokenMap {
        map.iter()
            .filter(|(name, _)| find_token(name).is_some_and(|spec| spec.login))
            .map(|(name, value)| (name.clone(), value.clone()))
            .collect()
    };
    ThemeManifest {
        tokens: ModeTokens {
            light: login_tokens(&manifest.tokens.light),
            dark: login_tokens(&manifest.tokens.dark),
        },
        typography: manifest
            .typography
            .as_ref()
            .and_then(|t| t.font.clone())
            .map(|font| Typography {
                offset: Default::default(),
                font: Some(font),
            }),
        layout: None,
        brand: manifest
            .brand
            .as_ref()
            .and_then(|b| b.logo.clone())
            .map(|logo| Brand {
                logo: Some(logo),
                window_icon: None,
            }),
        regions: Default::default(),
        icons: None,
        icon: None,
        preview: None,
        ..manifest.clone()
    }
}

fn sibling(login_root: &Path, kind: &str) -> PathBuf {
    let parent = login_root.parent().unwrap_or(login_root);
    parent.join(format!(
        "{LOGIN_THEME_DIR}{kind}-{}",
        random_hex(STAGING_SUFFIX_HEX_LEN)
    ))
}

/// 把 `tmp` 整目录换成 `login_root`；换失败就把旧的改回来。
fn swap_in(login_root: &Path, tmp: &Path) -> ThemeResult<()> {
    let old = sibling(login_root, OLD_SUFFIX);
    let had_old = login_root.exists();
    if had_old {
        fs::rename(login_root, &old)
            .map_err(|error| ThemeError::io("替换登录页主题失败", error))?;
    }
    if let Err(error) = fs::rename(tmp, login_root) {
        if had_old {
            let _ = fs::rename(&old, login_root);
        }
        let _ = fs::remove_dir_all(tmp);
        return Err(ThemeError::io("保存登录页主题失败", error));
    }
    let _ = fs::remove_dir_all(&old);
    Ok(())
}

fn write_copy(
    login_root: &Path,
    source_theme: Option<(&Path, &str)>,
    source: LoginThemeSource,
    account_key: &str,
) -> ThemeResult<LoginThemeState> {
    let tmp = sibling(login_root, TMP_SUFFIX);
    let result = fill_tmp(&tmp, source_theme, source, account_key);
    match result {
        Ok(state) => swap_in(login_root, &tmp).map(|_| state),
        Err(error) => {
            let _ = fs::remove_dir_all(&tmp);
            Err(error)
        }
    }
}

fn fill_tmp(
    tmp: &Path,
    source_theme: Option<(&Path, &str)>,
    source: LoginThemeSource,
    account_key: &str,
) -> ThemeResult<LoginThemeState> {
    let assets_dir = tmp.join(ASSETS_DIR);
    fs::create_dir_all(&assets_dir)
        .map_err(|error| ThemeError::io("创建登录页主题目录失败", error))?;
    let mut assets = Vec::new();
    if let Some((dir, _)) = source_theme {
        let manifest = reduce(&read_manifest(dir)?);
        let meta = read_meta(dir)?;
        for r in collect_refs(&manifest) {
            if assets
                .iter()
                .any(|known: &ThemeAssetInfo| known.hash == r.path)
            {
                continue;
            }
            let asset = find_asset(&meta.assets, &r.path)?.clone();
            let from = asset_path(dir, &asset)?;
            fs::copy(&from, asset_path(tmp, &asset)?)
                .map_err(|error| ThemeError::io("复制登录页主题资源失败", error))?;
            assets.push(asset);
        }
        write_json(&tmp.join(MANIFEST_FILE), &manifest)?;
    }
    let set_at_ms = super::now_ms();
    let theme_id = source_theme.map(|(_, id)| id.to_string());
    write_json(
        &tmp.join(SOURCE_FILE),
        &SourceFile {
            schema_version: LOGIN_SOURCE_SCHEMA_VERSION,
            source: source.clone(),
            theme_id: theme_id.clone(),
            account_key: account_key.to_string(),
            set_at_ms,
            assets,
        },
    )?;
    Ok(LoginThemeState {
        source,
        theme_id,
        set_at_ms: Some(set_at_ms),
    })
}

/// 选择登录页主题。`official` 直接删副本。
pub fn set(
    login_root: &Path,
    themes_root: &Path,
    source: LoginThemeSource,
    account_key: &str,
) -> ThemeResult<LoginThemeState> {
    let theme_id = match &source {
        LoginThemeSource::Mode(LoginThemeMode::Official) => {
            reset(login_root)?;
            return Ok(official_state());
        }
        LoginThemeSource::Mode(LoginThemeMode::FollowActive) => active::active_id(themes_root)?,
        LoginThemeSource::Theme { theme_id } => Some(theme_id.clone()),
    };
    let dir = theme_id
        .as_deref()
        .map(|id| theme_dir(themes_root, id))
        .transpose()?;
    let source_theme = dir.as_deref().zip(theme_id.as_deref());
    write_copy(login_root, source_theme, source, account_key)
}

/// 当前账号换了主题后调用：只有选了 `followActive` 且是这个账号设的才刷新。
pub fn refresh_follow(login_root: &Path, themes_root: &Path, account_key: &str) -> ThemeResult<()> {
    let Some(source) = read_source(login_root)? else {
        return Ok(());
    };
    if source.source != LoginThemeSource::Mode(LoginThemeMode::FollowActive)
        || source.account_key != account_key
    {
        return Ok(());
    }
    set(login_root, themes_root, source.source, account_key).map(|_| ())
}

/// 当前副本；没有设置或设成了官方返回 `None`。
pub fn get(login_root: &Path) -> ThemeResult<Option<LoginThemePayload>> {
    let Some(source) = read_source(login_root)? else {
        return Ok(None);
    };
    let (Some(theme_id), Some(manifest)) = (
        source.theme_id,
        read_json::<ThemeManifest>(&login_root.join(MANIFEST_FILE))?,
    ) else {
        return Ok(None);
    };
    Ok(Some(LoginThemePayload {
        theme_id,
        manifest,
        assets: source.assets,
        set_at_ms: source.set_at_ms,
    }))
}

pub fn read_asset(login_root: &Path, hash: &str, offset: u64, length: u64) -> ThemeResult<Vec<u8>> {
    let source = read_source(login_root)?
        .ok_or_else(|| ThemeError::new(codes::NOT_FOUND, "没有设置登录页主题"))?;
    let asset = find_asset(&source.assets, hash)?;
    read_range(&asset_path(login_root, asset)?, offset, length)
}

/// 删掉设备级副本（登录页「恢复官方登录页」）。不存在也算成功。
pub fn reset(login_root: &Path) -> ThemeResult<()> {
    match fs::remove_dir_all(login_root) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(ThemeError::io("删除登录页主题失败", error)),
    }
}
