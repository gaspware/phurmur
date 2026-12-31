CREATE TABLE answers (
  topic_id bigint PRIMARY KEY REFERENCES public.topics (id) ON DELETE CASCADE,
  post_id bigint NOT NULL REFERENCES public.posts (id) ON DELETE CASCADE,
  marked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX answers_post_idx ON answers (post_id);
