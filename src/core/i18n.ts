/**
 * The English text is the key, so a missing translation shows English.
 * A language is a map from English to its own text; none are included yet.
 */
let messages: Record<string, string> = {}
export const setMessages = (next: Record<string, string>) => void (messages = next)

export const t = (text: string, values: Record<string, string | number> = {}): string =>
  (messages[text] ?? text).replace(/\{(\w+)\}/g, (all, key) => String(values[key] ?? all))

export const tn = (one: string, many: string, n: number, values: Record<string, string | number> = {}): string => t(n === 1 ? one : many, { ...values, n })
