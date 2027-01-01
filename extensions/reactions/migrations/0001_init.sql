-- One reaction per member and post.
CREATE TABLE reactions (
  post_id bigint NOT NULL REFERENCES public.posts (id) ON DELETE CASCADE,
  user_id bigint NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  emoji text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)
);
CREATE INDEX reactions_user_idx ON reactions (user_id);

-- Posts whose author has been told, so taking a reaction back and giving it again tells them nothing new.
CREATE TABLE told (post_id bigint PRIMARY KEY REFERENCES public.posts (id) ON DELETE CASCADE);
