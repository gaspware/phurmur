-- Private messages between two or more members.
CREATE TABLE conversations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- May be empty. Then the names of the members are shown.
  title text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_message_at timestamptz NOT NULL DEFAULT now(),
  last_number integer NOT NULL DEFAULT 0
);
CREATE TABLE conversation_members (
  conversation_id bigint NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- The number of the last message the member has seen.
  read_number integer NOT NULL DEFAULT 0,
  -- Set when a message about what is new has been sent by email, until the member has been there.
  mailed_at timestamptz,
  PRIMARY KEY (conversation_id, user_id)
);
CREATE INDEX conversation_members_user_idx ON conversation_members (user_id);
CREATE TABLE messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversation_id bigint NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  number integer NOT NULL,
  author_id bigint REFERENCES users (id) ON DELETE SET NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (conversation_id, number)
);
CREATE INDEX messages_author_idx ON messages (author_id);
CREATE TABLE message_uploads (
  message_id bigint NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
  file text NOT NULL REFERENCES uploads (file) ON DELETE CASCADE,
  PRIMARY KEY (message_id, file)
);
CREATE INDEX message_uploads_file_idx ON message_uploads (file);
-- The only way a moderator gets to see a message, and only that one.
CREATE TABLE message_reports (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  message_id bigint NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
  reporter_id bigint REFERENCES users (id) ON DELETE SET NULL,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  handled_at timestamptz
);
CREATE UNIQUE INDEX message_reports_open_idx ON message_reports (message_id, reporter_id) WHERE handled_at IS NULL;

ALTER TABLE users
  -- Who may start a conversation with this member. Those who run the forum always can.
  ADD COLUMN messages_from text NOT NULL DEFAULT 'all' CHECK (messages_from IN ('all', 'staff')),
  -- The secret shared with an app for codes, sealed with the key on disk. Null when there is none.
  ADD COLUMN totp_secret text,
  -- The time step of the last code that was used, so none works twice.
  ADD COLUMN totp_step bigint NOT NULL DEFAULT 0;

CREATE TABLE passkeys (
  -- As the browser knows it.
  id text PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name text NOT NULL,
  -- SPKI, in DER.
  public_key bytea NOT NULL,
  counter bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz
);
CREATE INDEX passkeys_user_idx ON passkeys (user_id);
CREATE TABLE recovery_codes (
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- SHA-256. The codes are long and random, so that is enough.
  code_hash bytea NOT NULL,
  PRIMARY KEY (user_id, code_hash)
);

-- When the person last showed who they are, for changes to how the account is protected.
ALTER TABLE sessions ADD COLUMN proved_at timestamptz NOT NULL DEFAULT now();
-- second: a sign-in that still needs its second step. passkey: a question for a passkey to sign.
ALTER TABLE tokens DROP CONSTRAINT tokens_purpose_check, ADD CONSTRAINT tokens_purpose_check CHECK (purpose IN ('confirm', 'reset', 'outside', 'second', 'passkey'));
