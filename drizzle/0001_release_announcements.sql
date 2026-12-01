CREATE TABLE release_announcements (
  user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  release_tag TEXT NOT NULL,
  PRIMARY KEY (user_id, release_tag)
);
