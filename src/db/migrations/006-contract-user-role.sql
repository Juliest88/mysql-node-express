ALTER TABLE user MODIFY COLUMN role ENUM('Admin', 'Member') NOT NULL DEFAULT 'Member';
