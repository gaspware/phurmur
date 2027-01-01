-- Browsers that get notifications although the forum isn't open. They belong to a session, so signing out ends them.
CREATE TABLE push_devices (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  session_hash bytea NOT NULL REFERENCES sessions (token_hash) ON DELETE CASCADE,
  -- Where the maker of the browser takes messages for it, and the keys only that browser can read them with.
  endpoint text NOT NULL UNIQUE,
  public_key bytea NOT NULL,
  secret bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX push_devices_user_idx ON push_devices (user_id);
CREATE INDEX push_devices_session_idx ON push_devices (session_hash);

ALTER TABLE users
  -- How often a member gets an email with what they missed, and when they last got one.
  ADD COLUMN summary text NOT NULL DEFAULT 'none' CHECK (summary IN ('none', 'daily', 'weekly')),
  ADD COLUMN summary_at timestamptz NOT NULL DEFAULT now();

-- Emails that were read already, so a reply isn't posted twice when the mail server forgets that.
CREATE TABLE mail_received (
  id bytea PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now()
);
