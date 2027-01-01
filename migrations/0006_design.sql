-- How a section looks in lists: an emoji, and one of the colours in src/forum/parts.tsx.
ALTER TABLE sections ADD COLUMN icon text NOT NULL DEFAULT '';
ALTER TABLE sections ADD COLUMN colour text NOT NULL DEFAULT '';
-- Finds the latest topic of each section, which every section list shows.
CREATE INDEX topics_section_latest_idx ON topics (section_id, last_post_at DESC, id DESC) WHERE state = 'shown';
