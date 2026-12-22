-- Krikbuzz Live - MySQL 8 Database Schema
-- Persistent storage for authentication, live matches, balls, predictions, chat, and leaderboards.

CREATE DATABASE IF NOT EXISTS krikbuzz_live
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE krikbuzz_live;

-- 1. Users
CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  email VARCHAR(255) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('fan', 'admin') NOT NULL DEFAULT 'fan',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_users_email (email),
  INDEX idx_users_role (role)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Matches
CREATE TABLE IF NOT EXISTS matches (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  title VARCHAR(180) NOT NULL,
  team_a VARCHAR(80) NOT NULL,
  team_b VARCHAR(80) NOT NULL,
  venue VARCHAR(140) NOT NULL DEFAULT 'Krikbuzz Stadium, Mumbai',
  status ENUM('live', 'innings_break', 'completed') NOT NULL DEFAULT 'live',
  current_innings INT NOT NULL DEFAULT 1,
  match_cycle INT NOT NULL DEFAULT 1,
  overs_limit INT NOT NULL DEFAULT 5,
  last_seq INT NOT NULL DEFAULT 0,
  result_summary VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_matches_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Innings (scoped by match_id + cycle_number + innings_number)
CREATE TABLE IF NOT EXISTS innings (
  id INT AUTO_INCREMENT PRIMARY KEY,
  match_id VARCHAR(64) NOT NULL,
  cycle_number INT NOT NULL DEFAULT 1,
  innings_number INT NOT NULL,
  batting_team VARCHAR(80) NOT NULL,
  bowling_team VARCHAR(80) NOT NULL,
  status ENUM('in_progress', 'completed') NOT NULL DEFAULT 'in_progress',
  target_runs INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TIMESTAMP NULL,
  UNIQUE KEY uq_innings_match_cycle_num (match_id, cycle_number, innings_number),
  INDEX idx_innings_lookup (match_id, cycle_number, status),
  CONSTRAINT fk_innings_match FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Deliveries / Balls (source of truth for scoreboard & reconnect replay)
CREATE TABLE IF NOT EXISTS balls (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  match_id VARCHAR(64) NOT NULL,
  innings_id INT NOT NULL,
  cycle_number INT NOT NULL DEFAULT 1,
  innings_number INT NOT NULL,
  seq INT NOT NULL,
  over_number INT NOT NULL,
  ball_number INT NOT NULL,
  is_legal TINYINT(1) NOT NULL DEFAULT 1,
  runs INT NOT NULL DEFAULT 0,
  extras INT NOT NULL DEFAULT 0,
  extra_type ENUM('none', 'wide', 'no_ball') NOT NULL DEFAULT 'none',
  wicket TINYINT(1) NOT NULL DEFAULT 0,
  wicket_type VARCHAR(40) NULL,
  batter_name VARCHAR(80) NOT NULL,
  bowler_name VARCHAR(80) NOT NULL,
  commentary TEXT NULL,
  commentary_source ENUM('pending', 'gemini', 'fallback') NOT NULL DEFAULT 'pending',
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_balls_match_seq (match_id, seq),
  INDEX idx_balls_replay (match_id, seq),
  INDEX idx_balls_innings_over (match_id, cycle_number, innings_number, over_number),
  INDEX idx_balls_batter (match_id, cycle_number, innings_number, batter_name),
  INDEX idx_balls_bowler (match_id, cycle_number, innings_number, bowler_name),
  CONSTRAINT fk_balls_match FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE,
  CONSTRAINT fk_balls_innings FOREIGN KEY (innings_id) REFERENCES innings(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Predictions (one prediction per user per match cycle, innings, and over)
CREATE TABLE IF NOT EXISTS predictions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  match_id VARCHAR(64) NOT NULL,
  cycle_number INT NOT NULL DEFAULT 1,
  innings INT NOT NULL,
  over_number INT NOT NULL,
  bucket ENUM('0-5', '6-10', '11+') NOT NULL,
  actual_runs INT NULL,
  points INT NOT NULL DEFAULT 0,
  status ENUM('pending', 'scored') NOT NULL DEFAULT 'pending',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  scored_at TIMESTAMP NULL,
  UNIQUE KEY uq_predictions_unique (user_id, match_id, cycle_number, innings, over_number),
  INDEX idx_predictions_over (match_id, cycle_number, innings, over_number, status),
  INDEX idx_predictions_user (user_id, match_id),
  CONSTRAINT fk_predictions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_predictions_match FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Over evaluations (guarantees idempotent scoring per over)
CREATE TABLE IF NOT EXISTS over_evaluations (
  id INT AUTO_INCREMENT PRIMARY KEY,
  match_id VARCHAR(64) NOT NULL,
  cycle_number INT NOT NULL,
  innings INT NOT NULL,
  over_number INT NOT NULL,
  actual_runs INT NOT NULL,
  evaluated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_over_evaluations (match_id, cycle_number, innings, over_number),
  CONSTRAINT fk_over_eval_match FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Leaderboard (materialized totals kept in sync transactionally from scored predictions)
CREATE TABLE IF NOT EXISTS leaderboard (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  match_id VARCHAR(64) NOT NULL,
  total_points INT NOT NULL DEFAULT 0,
  correct_predictions INT NOT NULL DEFAULT 0,
  total_predictions INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_leaderboard_user_match (user_id, match_id),
  INDEX idx_leaderboard_rank (match_id, total_points DESC, correct_predictions DESC),
  CONSTRAINT fk_leaderboard_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_leaderboard_match FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. Fan Chat Messages (only moderated & approved messages are stored)
CREATE TABLE IF NOT EXISTS chat_messages (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  match_id VARCHAR(64) NOT NULL,
  message TEXT NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_chat_match_id (match_id, id),
  INDEX idx_chat_user_time (user_id, created_at),
  CONSTRAINT fk_chat_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_chat_match FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
