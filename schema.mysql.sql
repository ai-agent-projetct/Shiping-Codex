-- Target schema for a future MySQL 8.0+ deployment.
-- The running local app uses SQLite. This file does not switch its adapter to MySQL.
CREATE TABLE users (
  id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  email VARCHAR(254) NOT NULL UNIQUE,
  name VARCHAR(255) NOT NULL,
  password VARCHAR(255) NOT NULL,
  role VARCHAR(40) NOT NULL DEFAULT 'admin'
) ENGINE=InnoDB;

CREATE TABLE records (
  id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  model VARCHAR(100) NOT NULL,
  number VARCHAR(100) NOT NULL DEFAULT '',
  state VARCHAR(100) NOT NULL,
  data JSON NOT NULL,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  archived BOOLEAN NOT NULL DEFAULT FALSE,
  created_at VARCHAR(30) NOT NULL,
  updated_at VARCHAR(30) NOT NULL,
  INDEX records_model_state (model, archived, state, id)
) ENGINE=InnoDB;

CREATE TABLE activity (
  id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  record_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  kind VARCHAR(40) NOT NULL,
  body TEXT NOT NULL,
  created_at VARCHAR(30) NOT NULL,
  FOREIGN KEY (record_id) REFERENCES records(id),
  FOREIGN KEY (user_id) REFERENCES users(id),
  INDEX activity_record (record_id, id)
) ENGINE=InnoDB;

CREATE TABLE sessions (
  token CHAR(64) PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  csrf CHAR(64) NOT NULL,
  expires BIGINT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id),
  INDEX sessions_expiry (expires)
) ENGINE=InnoDB;

CREATE TABLE conversions (
  booking_id BIGINT UNSIGNED PRIMARY KEY,
  job_id BIGINT UNSIGNED NOT NULL UNIQUE,
  FOREIGN KEY (booking_id) REFERENCES records(id),
  FOREIGN KEY (job_id) REFERENCES records(id)
) ENGINE=InnoDB;

CREATE TABLE attachments (
  id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  record_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(255) NOT NULL,
  type VARCHAR(255) NOT NULL,
  size INT UNSIGNED NOT NULL,
  data MEDIUMBLOB NOT NULL,
  created_at VARCHAR(30) NOT NULL,
  FOREIGN KEY (record_id) REFERENCES records(id),
  INDEX attachments_record (record_id, id)
) ENGINE=InnoDB;
