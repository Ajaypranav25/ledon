/** Small text helpers shared by the protocol and OAuth code. */

const LINE_SEPARATOR = 0x2028;
const PARAGRAPH_SEPARATOR = 0x2029;

function isControl(code: number): boolean {
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === LINE_SEPARATOR || code === PARAGRAPH_SEPARATOR;
}

/** Replaces control characters and Unicode line separators with spaces. */
export function stripControlChars(value: string): string {
  let out = '';
  for (const ch of value) out += isControl(ch.codePointAt(0) ?? 0) ? ' ' : ch;
  return out;
}

/** A trimmed, single-line, length-capped version of `value`, or undefined if empty or not a string. */
export function cleanLabel(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = stripControlChars(value).trim().slice(0, max).trim();
  return cleaned === '' ? undefined : cleaned;
}
