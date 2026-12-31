CREATE TABLE settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL
);

-- People and groups

CREATE TABLE users (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  username text NOT NULL,
  email text NOT NULL,
  -- Null until the person has shown that the address is theirs.
  email_confirmed_at timestamptz,
  -- Null for people who only sign in through an outside account service.
  password_hash text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_username_key ON users (lower(username));
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE groups (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
  -- The built-in groups. Everyone is in guests or members without a row in user_groups.
  system text UNIQUE CHECK (system IN ('guests', 'members', 'moderators', 'admins')),
  position integer NOT NULL DEFAULT 0
);
INSERT INTO groups (name, system, position) VALUES
  ('Guests', 'guests', 0), ('Members', 'members', 1), ('Moderators', 'moderators', 2), ('Admins', 'admins', 3);

CREATE TABLE user_groups (
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  group_id bigint NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, group_id)
);
CREATE INDEX user_groups_group_idx ON user_groups (group_id);

CREATE TABLE sessions (
  -- SHA-256 of the cookie value, so a leaked database holds no usable sessions.
  token_hash bytea PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

-- Links sent by email, and sign-ins from outside that still need a username.
CREATE TABLE tokens (
  token_hash bytea PRIMARY KEY,
  purpose text NOT NULL CHECK (purpose IN ('confirm', 'reset', 'outside')),
  user_id bigint REFERENCES users (id) ON DELETE CASCADE,
  data jsonb NOT NULL DEFAULT '{}',
  expires_at timestamptz NOT NULL
);
CREATE INDEX tokens_user_idx ON tokens (user_id);

CREATE TABLE outside_accounts (
  issuer text NOT NULL,
  subject text NOT NULL,
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (issuer, subject)
);
CREATE INDEX outside_accounts_user_idx ON outside_accounts (user_id);

-- The forum

CREATE TABLE sections (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  parent_id bigint REFERENCES sections (id) ON DELETE RESTRICT,
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  position integer NOT NULL DEFAULT 0
);

-- A row here overrides the permission's default for that group. Section rows win over the general one.
CREATE TABLE permissions (
  group_id bigint NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  section_id bigint REFERENCES sections (id) ON DELETE CASCADE,
  permission text NOT NULL,
  allowed boolean NOT NULL,
  UNIQUE NULLS NOT DISTINCT (group_id, section_id, permission)
);

-- Authors become null when an account is deleted, which leaves the post anonymous.
CREATE TABLE topics (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  section_id bigint NOT NULL REFERENCES sections (id) ON DELETE RESTRICT,
  author_id bigint REFERENCES users (id) ON DELETE SET NULL,
  title text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_post_at timestamptz NOT NULL DEFAULT now(),
  reply_count integer NOT NULL DEFAULT 0
);
CREATE INDEX topics_section_idx ON topics (section_id, last_post_at DESC, id DESC);
CREATE INDEX topics_author_idx ON topics (author_id, id DESC);

CREATE TABLE posts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  topic_id bigint NOT NULL REFERENCES topics (id) ON DELETE CASCADE,
  -- 1 is the topic's first post. Gives each post its page.
  number integer NOT NULL,
  author_id bigint REFERENCES users (id) ON DELETE SET NULL,
  -- Markdown as written. It is turned into HTML when read, so a fix to the
  -- renderer also covers old posts.
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (topic_id, number)
);
CREATE INDEX posts_author_idx ON posts (author_id);

-- Extensions and background work

CREATE TABLE extensions (
  id text PRIMARY KEY,
  version text NOT NULL,
  -- Folder under DATA_DIR/extensions. Null for the ones that come with Phurmur.
  folder text,
  enabled boolean NOT NULL DEFAULT false,
  -- What the admin agreed to. An update that asks for more waits for a new yes.
  approved jsonb NOT NULL DEFAULT '{"capabilities": [], "hosts": []}',
  settings jsonb NOT NULL DEFAULT '{}',
  error text
);

CREATE TABLE jobs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}',
  run_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  locked_at timestamptz,
  last_error text
);
CREATE INDEX jobs_due_idx ON jobs (run_at);

CREATE TABLE schedules (
  name text PRIMARY KEY,
  last_run timestamptz NOT NULL
);

CREATE TABLE log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL,
  message text NOT NULL
);
CREATE INDEX log_source_idx ON log (source, id DESC);
