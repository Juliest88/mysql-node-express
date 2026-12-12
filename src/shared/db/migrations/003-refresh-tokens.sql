CREATE TABLE IF NOT EXISTS refresh_tokens (
  token_hash   BINARY(32)       NOT NULL,
  family_id    BINARY(16)       NOT NULL,
  user_id      INT UNSIGNED     NOT NULL,
  auth_version INT UNSIGNED     NOT NULL,
  expires_at   DATETIME(6)      NOT NULL,
  used         TINYINT UNSIGNED NOT NULL DEFAULT 0,

  PRIMARY KEY (token_hash),
  INDEX ix_refresh_family (family_id),
  INDEX ix_refresh_user_expiration (user_id, expires_at),
  INDEX ix_refresh_expiration (expires_at),

  CONSTRAINT fk_refresh_user
    FOREIGN KEY (user_id) REFERENCES user (id) ON DELETE CASCADE,
  CONSTRAINT ck_refresh_used CHECK (used IN (0, 1))
) ENGINE = InnoDB;
