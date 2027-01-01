-- What the admin changed in each theme. Kept apart from the theme, so an update leaves it alone.
CREATE TABLE themes (
  id text PRIMARY KEY,
  -- Folder under DATA_DIR/themes. Null for the ones that come with Phurmur.
  folder text,
  look jsonb NOT NULL DEFAULT '{}',
  css text NOT NULL DEFAULT '',
  -- By page. A page that isn't here uses the theme's own layout.
  layouts jsonb NOT NULL DEFAULT '{}'
);
INSERT INTO themes (id, look) SELECT 'starter', jsonb_build_object('accent', value) FROM settings WHERE key = 'accent';
DELETE FROM settings WHERE key = 'accent';

-- Pages the admin writes, such as Rules or About.
CREATE TABLE pages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  title text NOT NULL,
  show_title boolean NOT NULL DEFAULT true,
  published boolean NOT NULL DEFAULT false,
  layout jsonb NOT NULL DEFAULT '{}'
);

-- Images the admin uploaded. The file is named after its contents and is in DATA_DIR/images.
CREATE TABLE images (
  file text PRIMARY KEY,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE users ADD COLUMN show_online boolean NOT NULL DEFAULT true;
ALTER TABLE sessions ADD COLUMN last_seen_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX sessions_seen_idx ON sessions (last_seen_at);
CREATE INDEX topics_latest_idx ON topics (last_post_at DESC, id DESC);
