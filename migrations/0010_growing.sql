-- Groups that members join by themselves. Null days: only an admin adds members.
ALTER TABLE groups
  ADD COLUMN auto_days integer,
  ADD COLUMN auto_posts integer NOT NULL DEFAULT 0,
  -- Days without a warning.
  ADD COLUMN auto_clean integer NOT NULL DEFAULT 0,
  -- Shows the group's name beside what its members write.
  ADD COLUMN shown boolean NOT NULL DEFAULT false;
UPDATE groups SET shown = true WHERE system IN ('moderators', 'admins');
-- by_itself: joined through the numbers above, and leaves again when they no longer fit.
ALTER TABLE user_groups ADD COLUMN by_itself boolean NOT NULL DEFAULT false;
ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check,
  ADD CONSTRAINT notifications_kind_check CHECK (kind IN ('reply', 'mention', 'quote', 'approved', 'extension', 'group'));

-- The language a member chose. Null follows the forum.
ALTER TABLE users ADD COLUMN language text;

-- Keys for other programs. A program can do what the member can do, and only reads unless can_write is set.
CREATE TABLE api_keys (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name text NOT NULL,
  -- SHA-256. The key itself is shown once.
  token_hash bytea NOT NULL UNIQUE,
  can_write boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz
);
CREATE INDEX api_keys_user_idx ON api_keys (user_id);

-- Numbers that can't be counted afterwards. Only totals, never who.
CREATE TABLE day_counts (
  day date NOT NULL,
  name text NOT NULL,
  n bigint NOT NULL,
  PRIMARY KEY (day, name)
);
CREATE INDEX posts_created_idx ON posts (created_at);
CREATE INDEX users_created_idx ON users (created_at);
