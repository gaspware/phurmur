-- shown: everyone. waiting: the author and moderators, until it is approved. hidden: moderators.
-- A topic's own state covers its first post.
ALTER TABLE topics
  ADD COLUMN state text NOT NULL DEFAULT 'shown' CHECK (state IN ('shown', 'waiting', 'hidden')),
  -- Why it had to wait. Empty once a moderator has let it through.
  ADD COLUMN hold_reason text,
  ADD COLUMN pinned boolean NOT NULL DEFAULT false,
  ADD COLUMN locked boolean NOT NULL DEFAULT false,
  -- The highest number given to a post. reply_count only counts replies that are shown.
  ADD COLUMN last_number integer NOT NULL DEFAULT 1;
UPDATE topics SET last_number = reply_count + 1;
ALTER TABLE posts
  ADD COLUMN state text NOT NULL DEFAULT 'shown' CHECK (state IN ('shown', 'waiting', 'hidden')),
  ADD COLUMN hold_reason text;
CREATE INDEX topics_waiting_idx ON topics (section_id) WHERE state = 'waiting';
CREATE INDEX posts_waiting_idx ON posts (topic_id) WHERE state = 'waiting';
DROP INDEX topics_section_idx;
CREATE INDEX topics_section_idx ON topics (section_id, pinned DESC, last_post_at DESC, id DESC);

-- Where a merged topic went, so old links keep working.
CREATE TABLE merged_topics (
  id bigint PRIMARY KEY,
  topic_id bigint NOT NULL REFERENCES topics (id) ON DELETE CASCADE
);
CREATE INDEX merged_topics_topic_idx ON merged_topics (topic_id);

CREATE TABLE reports (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  post_id bigint NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
  reporter_id bigint REFERENCES users (id) ON DELETE SET NULL,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  handled_at timestamptz
);
CREATE UNIQUE INDEX reports_open_idx ON reports (post_id, reporter_id) WHERE handled_at IS NULL;

CREATE TABLE warnings (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- When the member said they had read it.
  seen_at timestamptz
);
CREATE INDEX warnings_user_idx ON warnings (user_id);
-- The year 9999 stands for a suspension without an end.
ALTER TABLE users ADD COLUMN suspended_until timestamptz, ADD COLUMN suspended_reason text;

CREATE TABLE moderation_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  actor_id bigint REFERENCES users (id) ON DELETE SET NULL,
  action text NOT NULL,
  -- Null for what is done to a member.
  section_id bigint REFERENCES sections (id) ON DELETE SET NULL,
  topic_id bigint REFERENCES topics (id) ON DELETE SET NULL,
  post_id bigint REFERENCES posts (id) ON DELETE SET NULL,
  user_id bigint REFERENCES users (id) ON DELETE SET NULL,
  -- The topic's title or the member's name at the time, also when it is gone.
  subject text NOT NULL,
  detail text NOT NULL DEFAULT ''
);
CREATE INDEX moderation_log_section_idx ON moderation_log (section_id, id DESC);
