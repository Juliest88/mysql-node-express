CREATE TABLE IF NOT EXISTS audit_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  actor_id INT UNSIGNED NOT NULL,
  target_id INT UNSIGNED NOT NULL,
  event_type VARCHAR(64) NOT NULL,
  changed_fields JSON NOT NULL,
  request_id VARCHAR(36) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX ix_audit_target (target_id, created_at),
  INDEX ix_audit_actor (actor_id, created_at)
) ENGINE = InnoDB;
