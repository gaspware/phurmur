import { t } from '../core/i18n.ts'

/** What the scripts of the writing form say. A test checks that nothing is missing. */
export const writeTexts = (): Record<string, string> => Object.fromEntries([
  'Draft saved', 'Adding the file…', 'That didn’t work. Try again.', 'There is no text yet.', '{n} characters left', '{n} characters too many',
  'Text tools', 'Text style', 'Text', 'Heading', 'Small heading', 'More', 'Drop the files here', 'Bold', 'Italic', 'Strikethrough', 'Link', 'Bulleted list', 'Numbered list', 'Quote', 'Code', 'Code block', 'Table', 'Image', 'File', 'Hidden text', 'What is hidden here? Everyone sees this.',
  'Undo', 'Redo', 'Write Markdown', 'Use the visual editor', 'Write here. Type @ to mention someone.',
  'Address of the link', 'Add link', 'Remove link', 'Describe the picture for those who can’t see it', 'Remove picture',
  'Add row', 'Add column', 'Remove row', 'Remove column', 'Remove table', 'Members',
  'Blocks', 'Add block', 'Wide image', 'Images side by side', 'Columns', 'Note', 'Line', 'Move up', 'Move down', 'Copy', 'Remove', 'Choose what is around it', 'Drag to move, or click to choose the block',
  'Text below the picture', 'Title of the note',
].map((text) => [text, t(text)]))
