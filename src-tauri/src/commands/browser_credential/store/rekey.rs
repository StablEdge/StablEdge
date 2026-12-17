//! 旧全局密钥 → 账号作用域密钥的逐行重加密；进度写入 `vault_rekey_journal`，中断后可续跑。

use rusqlite::{params, OptionalExtension};

use super::super::crypto::{decrypt_password, encrypt_password};
use super::{now_ms, StoreError, Vault, APP_META_KEY_ACTIVE_KEY_ID, LEGACY_KEY_ID};

impl Vault {
    pub(super) fn resume_rekey(&mut self) -> Result<(), StoreError> {
        let remaining: i64 = self
            .conn
            .query_row(
                "SELECT COUNT(*) FROM browser_credentials WHERE key_id <> ?1",
                [&self.active_key_id],
                |row| row.get(0),
            )
            .map_err(|error| StoreError::Query(error.to_string()))?;
        if remaining == 0 {
            self.finish_rekey()?;
            return Ok(());
        }
        if self.legacy_cipher.is_none() {
            return Err(StoreError::Crypto(
                "legacy vault rows exist but the legacy read key is unavailable".to_owned(),
            ));
        }
        self.conn
            .execute(
                "INSERT INTO vault_rekey_journal (
                    singleton, source_key_id, target_key_id, last_row_id, state, updated_at
                 ) VALUES (1, ?1, ?2, NULL, 'applying', ?3)
                 ON CONFLICT(singleton) DO UPDATE SET
                    target_key_id=excluded.target_key_id,
                    state='applying',
                    updated_at=excluded.updated_at",
                params![LEGACY_KEY_ID, self.active_key_id, now_ms()],
            )
            .map_err(|error| StoreError::Write(error.to_string()))?;

        loop {
            let row = self
                .conn
                .query_row(
                    "SELECT id, password_cipher, key_id
                     FROM browser_credentials
                     WHERE key_id <> ?1 ORDER BY id LIMIT 1",
                    [&self.active_key_id],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(2)?,
                        ))
                    },
                )
                .optional()
                .map_err(|error| StoreError::Query(error.to_string()))?;
            let Some((id, encrypted, source_key_id)) = row else {
                break;
            };
            let plaintext = decrypt_password(self.cipher_for(&source_key_id)?, &encrypted)?;
            let reencrypted = encrypt_password(&self.cipher, &plaintext)?;
            let transaction = self
                .conn
                .unchecked_transaction()
                .map_err(|error| StoreError::Write(error.to_string()))?;
            transaction
                .execute(
                    "UPDATE browser_credentials
                     SET password_cipher=?2, key_id=?3, key_version=2
                     WHERE id=?1 AND key_id=?4",
                    params![id, reencrypted, self.active_key_id, source_key_id],
                )
                .map_err(|error| StoreError::Write(error.to_string()))?;
            transaction
                .execute(
                    "UPDATE vault_rekey_journal
                     SET last_row_id=?1, updated_at=?2 WHERE singleton=1",
                    params![id, now_ms()],
                )
                .map_err(|error| StoreError::Write(error.to_string()))?;
            transaction
                .commit()
                .map_err(|error| StoreError::Write(error.to_string()))?;
        }
        self.verify_rekey()?;
        self.finish_rekey()
    }

    fn verify_rekey(&self) -> Result<(), StoreError> {
        let mut statement = self
            .conn
            .prepare(
                "SELECT password_cipher FROM browser_credentials
                 WHERE key_id=?1 ORDER BY id",
            )
            .map_err(|error| StoreError::Query(error.to_string()))?;
        let rows = statement
            .query_map([&self.active_key_id], |row| row.get::<_, String>(0))
            .map_err(|error| StoreError::Query(error.to_string()))?;
        for encrypted in rows {
            decrypt_password(
                &self.cipher,
                &encrypted.map_err(|error| StoreError::Query(error.to_string()))?,
            )?;
        }
        self.conn
            .execute(
                "UPDATE vault_rekey_journal
                 SET state='verified', updated_at=?1 WHERE singleton=1",
                [now_ms()],
            )
            .map_err(|error| StoreError::Write(error.to_string()))?;
        Ok(())
    }

    fn finish_rekey(&self) -> Result<(), StoreError> {
        self.conn
            .execute(
                "INSERT OR REPLACE INTO app_meta (key, value) VALUES (?1, ?2)",
                params![APP_META_KEY_ACTIVE_KEY_ID, self.active_key_id],
            )
            .map_err(|error| StoreError::Write(error.to_string()))?;
        self.conn
            .execute(
                "UPDATE vault_rekey_journal
                 SET state='complete', updated_at=?1
                 WHERE singleton=1 AND target_key_id=?2",
                params![now_ms(), self.active_key_id],
            )
            .map_err(|error| StoreError::Write(error.to_string()))?;
        Ok(())
    }
}
