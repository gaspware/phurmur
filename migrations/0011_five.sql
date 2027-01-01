-- Following a section, a tag or a member. Topics have follows.
CREATE TABLE watches (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  section_id bigint REFERENCES sections (id) ON DELETE CASCADE,
  tag_id bigint REFERENCES tags (id) ON DELETE CASCADE,
  member_id bigint REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(section_id, tag_id, member_id) = 1),
  UNIQUE NULLS NOT DISTINCT (user_id, section_id, tag_id, member_id)
);
CREATE INDEX watches_section_idx ON watches (section_id) WHERE section_id IS NOT NULL;
CREATE INDEX watches_tag_idx ON watches (tag_id) WHERE tag_id IS NOT NULL;
CREATE INDEX watches_member_idx ON watches (member_id) WHERE member_id IS NOT NULL;
ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check,
  ADD CONSTRAINT notifications_kind_check CHECK (kind IN ('reply', 'topic', 'mention', 'quote', 'approved', 'extension', 'group'));

-- Changing the email address and the username.
ALTER TABLE tokens DROP CONSTRAINT tokens_purpose_check, ADD CONSTRAINT tokens_purpose_check CHECK (purpose IN ('confirm', 'reset', 'outside', 'second', 'passkey', 'email'));
-- Earlier names keep leading to the member, and nobody else can take them. In small letters.
CREATE TABLE old_usernames (
  username text PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX old_usernames_user_idx ON old_usernames (user_id);

-- SHA-256 of the email addresses of spammers whose account was deleted, so they can't come back with the same one.
CREATE TABLE blocked_emails (
  hash bytea PRIMARY KEY,
  blocked_at timestamptz NOT NULL DEFAULT now()
);
