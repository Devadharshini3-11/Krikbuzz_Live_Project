-- Krikbuzz Live - Seed Data
-- Creates the always-live demo cricket match and initial innings.
-- Note: Admin user is created securely via environment variables (ADMIN_EMAIL / ADMIN_PASSWORD)
-- in backend/services/authService.js during initialization. Never hardcode credentials in SQL.

USE krikbuzz_live;

INSERT INTO matches (id, title, team_a, team_b, venue, status, current_innings, match_cycle, overs_limit, last_seq)
VALUES (
  'demo',
  'India AI Strikers vs Royal Challengers XI',
  'India AI Strikers',
  'Royal Challengers XI',
  'Krikbuzz Arena, Bengaluru',
  'live',
  1,
  1,
  5,
  0
)
ON DUPLICATE KEY UPDATE
  title = VALUES(title),
  team_a = VALUES(team_a),
  team_b = VALUES(team_b);

INSERT IGNORE INTO innings (match_id, cycle_number, innings_number, batting_team, bowling_team, status, target_runs)
VALUES (
  'demo',
  1,
  1,
  'India AI Strikers',
  'Royal Challengers XI',
  'in_progress',
  NULL
);
