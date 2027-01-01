/** Small drawings in the colour of the text around them. They only decorate, so each needs words next to it. */
const shapes = {
  search: <><circle cx="11" cy="11" r="7" /><path d="m16.5 16.5 4.5 4.5" /></>,
  bell: <><path d="M6 10a6 6 0 0 1 12 0c0 5 2 6.5 2 6.5H4S6 15 6 10Z" /><path d="M10 20h4" /></>,
  mail: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m4 7 8 6 8-6" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  reply: <path d="m9 7-5 5 5 5M4 12h10a6 6 0 0 1 6 6v1" />,
  quote: <path d="M5 17c3-1 4-3 4-6H4V6h6v5M14 17c3-1 4-3 4-6h-5V6h6v5" />,
  save: <path d="M7 4h10v16l-5-4-5 4V4Z" />,
  more: <><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>,
  pin: <path d="M9 4h6l-1 6 3 3H7l3-3-1-6ZM12 13v7" />,
  lock: <><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>,
  talk: <path d="M4 5h16v11h-9l-5 4v-4H4V5Z" />,
  up: <path d="M12 19V6m-6 6 6-6 6 6" />,
  down: <path d="M12 5v13m-6-6 6 6 6-6" />,
}
export const Icon = ({ name }: { name: keyof typeof shapes }) => (
  <svg class="svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false">{shapes[name]}</svg>
)
