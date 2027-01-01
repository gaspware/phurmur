-- Tags. They reach across sections, and a topic can have a few.
CREATE TABLE tags (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- From the name. Two names with the same slug are the same tag.
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE topic_tags (
  topic_id bigint NOT NULL REFERENCES topics (id) ON DELETE CASCADE,
  tag_id bigint NOT NULL REFERENCES tags (id) ON DELETE CASCADE,
  position smallint NOT NULL,
  PRIMARY KEY (topic_id, tag_id)
);
CREATE INDEX topic_tags_tag_idx ON topic_tags (tag_id);
-- As written, with commas between.
ALTER TABLE drafts ADD COLUMN tags text NOT NULL DEFAULT '';

CREATE TABLE saved_posts (
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  post_id bigint NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, post_id)
);
CREATE INDEX saved_posts_post_idx ON saved_posts (post_id);

CREATE TABLE ignores (
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  ignored_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, ignored_id),
  CHECK (user_id <> ignored_id)
);
CREATE INDEX ignores_ignored_idx ON ignores (ignored_id);

-- What a file was called. Empty for images, which are shown and not downloaded.
ALTER TABLE uploads ADD COLUMN name text NOT NULL DEFAULT '';

-- What the page behind a link says about itself. found is false until it has been read, or when it says nothing.
CREATE TABLE link_previews (
  url text PRIMARY KEY,
  found boolean NOT NULL DEFAULT false,
  title text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  site text NOT NULL DEFAULT '',
  image text REFERENCES uploads (file) ON DELETE SET NULL,
  tried_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX link_previews_image_idx ON link_previews (image) WHERE image IS NOT NULL;
