-- Where an extension or theme came from. Updates only come from the same place, because
-- another marketplace, or a file, can hold something else under the same id.
ALTER TABLE extensions
  -- The address of the marketplace. Null for a file, and for what comes with Phurmur.
  ADD COLUMN source text,
  -- The newest version there, when it is newer than this one.
  ADD COLUMN latest text,
  -- Why this version should no longer be used.
  ADD COLUMN withdrawn text;
ALTER TABLE themes
  ADD COLUMN source text,
  ADD COLUMN latest text,
  ADD COLUMN withdrawn text;
