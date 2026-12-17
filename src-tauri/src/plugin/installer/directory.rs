use std::path::Path;

use super::InstallError;

pub(super) fn switch(
    staging: &Path,
    destination: &Path,
    backup: &Path,
) -> Result<(), InstallError> {
    remove_backup(backup)?;
    if destination.exists() {
        std::fs::rename(destination, backup)?;
    }
    if let Err(error) = std::fs::rename(staging, destination) {
        if backup.exists() {
            let _ = std::fs::rename(backup, destination);
        }
        return Err(error.into());
    }
    Ok(())
}

pub(super) fn switch_optional(
    staging: Option<&Path>,
    destination: &Path,
    backup: &Path,
) -> Result<(), InstallError> {
    remove_backup(backup)?;
    if destination.exists() {
        std::fs::rename(destination, backup)?;
    }
    if let Some(staging) = staging {
        if let Err(error) = std::fs::rename(staging, destination) {
            if backup.exists() {
                let _ = std::fs::rename(backup, destination);
            }
            return Err(error.into());
        }
    }
    Ok(())
}

pub(super) fn rollback(destination: &Path, backup: &Path) {
    if destination.exists() {
        let _ = std::fs::remove_dir_all(destination);
    }
    if backup.exists() {
        let _ = std::fs::rename(backup, destination);
    }
}

pub(super) fn remove_backup(backup: &Path) -> Result<(), InstallError> {
    if backup.is_dir() {
        std::fs::remove_dir_all(backup)?;
    } else if backup.exists() {
        std::fs::remove_file(backup)?;
    }
    Ok(())
}
