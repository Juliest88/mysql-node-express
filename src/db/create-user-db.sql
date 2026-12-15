-- Run this script against the database you created for the tutorial.
CREATE TABLE IF NOT EXISTS user (
  id INT PRIMARY KEY AUTO_INCREMENT,
  username VARCHAR(25) UNIQUE NOT NULL,
  password CHAR(60) NOT NULL,
  first_name VARCHAR(50) NOT NULL,
  last_name VARCHAR(50) NOT NULL,
  email VARCHAR(100) UNIQUE NOT NULL,
  role ENUM('Admin', 'SuperUser') NOT NULL DEFAULT 'SuperUser',
  age INT NOT NULL DEFAULT 0,
  CHECK (age BETWEEN 0 AND 150)
);
