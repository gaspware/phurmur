import { t } from '../core/i18n.ts'

/** What the scripts of the editors say. A test checks that nothing is missing. */
export const editorTexts = (): Record<string, string> => Object.fromEntries([
  'That didn’t work. Reload the page and try again.',
  'There is nothing to show yet. Write a first topic to see this page here.',
  'Computer',
  'Phone',
  'As a visitor',
  'Visitors',
  'Members',
  'Move {block} up',
  'Move {block} down',
  'Add a block to {area}',
  'Cancel',
  'Add block',
  'Empty',
  'All sections',
  'This block needs an extension that isn’t on. It keeps its settings.',
  'Who sees it',
  'Everyone',
  'Move to',
  'Stay here',
  'Make a copy',
  'Remove block',
  'No image',
  'Upload another',
  'Save',
  'Undo',
  'Not saved yet.',
  'Saved.',
  // Slots and the category for extensions, which are named in code.
  'Buttons', 'Cards', 'First', 'Second', 'Third', 'Extensions',
].map((text) => [text, t(text)]))
