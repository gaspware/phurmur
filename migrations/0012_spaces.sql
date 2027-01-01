-- Sections that an extension makes and decides over. They stay out of the lists of sections.
ALTER TABLE sections ADD COLUMN extension text;
-- Each has two groups of its own: who is in it, and who leads it. Nobody sees those groups elsewhere.
ALTER TABLE groups
  ADD COLUMN space_id bigint REFERENCES sections (id) ON DELETE CASCADE,
  ADD COLUMN role text CHECK (role IN ('member', 'leader')),
  ADD CHECK ((space_id IS NULL) = (role IS NULL)),
  ADD UNIQUE (space_id, role);
ALTER TABLE user_groups ADD COLUMN added_at timestamptz NOT NULL DEFAULT now();
