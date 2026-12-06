-- Run against the intended database. Existing data is never dropped.
CREATE TABLE IF NOT EXISTS user (
  id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  username VARCHAR(25) NOT NULL,
  password CHAR(60) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  first_name VARCHAR(50) NOT NULL,
  last_name VARCHAR(50) NOT NULL,
  email VARCHAR(254) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  role ENUM('Admin', 'SuperUser') NOT NULL DEFAULT 'SuperUser',
  age TINYINT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  CONSTRAINT uq_user_username UNIQUE (username),
  CONSTRAINT uq_user_email UNIQUE (email),
  CONSTRAINT chk_user_age CHECK (age <= 150)
) ENGINE = InnoDB
  DEFAULT CHARSET = utf8mb4
  COLLATE = utf8mb4_unicode_ci;
