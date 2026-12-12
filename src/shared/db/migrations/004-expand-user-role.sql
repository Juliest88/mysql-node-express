ALTER TABLE user MODIFY COLUMN role ENUM('Admin', 'SuperUser', 'Member') NOT NULL DEFAULT 'SuperUser';
