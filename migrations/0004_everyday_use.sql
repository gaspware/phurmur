-- Editing. What a post said before is kept for moderators.
ALTER TABLE posts ADD COLUMN edited_at timestamptz;
CREATE TABLE post_edits (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  post_id bigint NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
  editor_id bigint REFERENCES users (id) ON DELETE SET NULL,
  at timestamptz NOT NULL DEFAULT now(),
  -- As it was before this edit. The title only for a topic's first post.
  title text,
  body text NOT NULL
);
CREATE INDEX post_edits_post_idx ON post_edits (post_id, id);

-- Images members add to posts, and their avatars. The files are in DATA_DIR/uploads.
CREATE TABLE uploads (
  file text PRIMARY KEY,
  user_id bigint REFERENCES users (id) ON DELETE SET NULL,
  size integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- An upload that no post, draft or avatar uses is removed after a day.
CREATE TABLE post_uploads (
  post_id bigint NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
  file text NOT NULL REFERENCES uploads (file) ON DELETE CASCADE,
  PRIMARY KEY (post_id, file)
);
CREATE INDEX post_uploads_file_idx ON post_uploads (file);

ALTER TABLE users
  ADD COLUMN avatar text REFERENCES uploads (file) ON DELETE SET NULL,
  -- Which notifications also come by email. mentions also covers quotes.
  ADD COLUMN email_about text NOT NULL DEFAULT 'all' CHECK (email_about IN ('all', 'mentions', 'none')),
  -- Follow a topic by writing in it.
  ADD COLUMN auto_follow boolean NOT NULL DEFAULT true,
  -- Everything before this counts as read.
  ADD COLUMN all_read_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX users_avatar_idx ON users (avatar) WHERE avatar IS NOT NULL;

-- One per member and place: a reply in a topic, or a new topic in a section.
CREATE TABLE drafts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  section_id bigint REFERENCES sections (id) ON DELETE CASCADE,
  topic_id bigint REFERENCES topics (id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT '',
  body text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (user_id, section_id, topic_id),
  CHECK ((section_id IS NULL) <> (topic_id IS NULL))
);

-- How far someone has read: when the last post they saw was written.
CREATE TABLE topic_reads (
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  topic_id bigint NOT NULL REFERENCES topics (id) ON DELETE CASCADE,
  read_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, topic_id)
);
CREATE INDEX topic_reads_topic_idx ON topic_reads (topic_id);

CREATE TABLE follows (
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  topic_id bigint NOT NULL REFERENCES topics (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, topic_id)
);
CREATE INDEX follows_topic_idx ON follows (topic_id);

CREATE TABLE notifications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('reply', 'mention', 'quote', 'approved', 'extension')),
  actor_id bigint REFERENCES users (id) ON DELETE SET NULL,
  topic_id bigint REFERENCES topics (id) ON DELETE CASCADE,
  -- For replies the first one the member hasn't seen.
  post_id bigint REFERENCES posts (id) ON DELETE CASCADE,
  replies integer NOT NULL DEFAULT 1,
  -- Only for kind extension.
  extension text,
  text text,
  path text,
  created_at timestamptz NOT NULL DEFAULT now(),
  seen_at timestamptz
);
CREATE INDEX notifications_user_idx ON notifications (user_id, id DESC);
CREATE INDEX notifications_unseen_idx ON notifications (user_id) WHERE seen_at IS NULL;
CREATE INDEX notifications_topic_idx ON notifications (topic_id);
CREATE INDEX notifications_post_idx ON notifications (post_id);
-- More replies to the same topic raise the number on the one that is there.
CREATE UNIQUE INDEX notifications_reply_idx ON notifications (user_id, topic_id) WHERE kind = 'reply' AND seen_at IS NULL;

-- Search. "simple" works for every language, because it changes no words. Marks inside
-- addresses and code become spaces, so a part of them is found too, and names of
-- uploaded files are left out. A topic's first post is
-- also found by the title, which counts for more.
CREATE FUNCTION search_words(words text) RETURNS tsvector LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
  $$ SELECT to_tsvector('simple'::regconfig, translate(regexp_replace(words, '\]\(/uploads/[^)]*\)', ']', 'g'), './-_@:#?=&+%''’<>', repeat(' ', 16))) $$;
ALTER TABLE posts ADD COLUMN search tsvector NOT NULL DEFAULT '';
CREATE FUNCTION set_post_search() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  NEW.search := search_words(NEW.body);
  IF NEW.number = 1 THEN
    NEW.search := setweight(search_words((SELECT title FROM topics WHERE id = NEW.topic_id)), 'A') || NEW.search;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER post_search BEFORE INSERT OR UPDATE OF body, number, topic_id ON posts FOR EACH ROW EXECUTE FUNCTION set_post_search();
CREATE FUNCTION set_title_search() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  UPDATE posts SET number = number WHERE topic_id = NEW.id AND number = 1;
  RETURN NULL;
END $$;
CREATE TRIGGER title_search AFTER UPDATE OF title ON topics FOR EACH ROW EXECUTE FUNCTION set_title_search();
UPDATE posts SET number = number;
CREATE INDEX posts_search_idx ON posts USING gin (search);
