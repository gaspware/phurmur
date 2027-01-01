-- A poll belongs to the first post of a topic, so it survives when topics are merged.
CREATE TABLE polls (
  post_id bigint PRIMARY KEY REFERENCES public.posts (id) ON DELETE CASCADE,
  question text NOT NULL,
  -- Whether someone can choose more than one.
  several boolean NOT NULL DEFAULT false,
  -- Null while nobody has decided when it ends.
  closes_at timestamptz
);
CREATE TABLE options (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  post_id bigint NOT NULL REFERENCES polls (post_id) ON DELETE CASCADE,
  text text NOT NULL
);
CREATE INDEX options_post_idx ON options (post_id);
CREATE TABLE votes (
  option_id bigint NOT NULL REFERENCES options (id) ON DELETE CASCADE,
  user_id bigint NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  PRIMARY KEY (option_id, user_id)
);
CREATE INDEX votes_user_idx ON votes (user_id);
