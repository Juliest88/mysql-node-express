ALTER TABLE user ADD INDEX ix_user_role_id (role, id), ALGORITHM=INPLACE, LOCK=NONE;
