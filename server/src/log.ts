/**
 * One-line-per-event logger. Callers pass an event name and a few scalar
 * fields; never pass tokens, passwords, tool arguments or tool results.
 */
export type LogValue = string | number | boolean | null | undefined;
export type LogFields = Readonly<Record<string, LogValue>>;
export type LogLevel = 'info' | 'warn' | 'error';

export interface Logger {
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
}

const BARE_VALUE = /^[A-Za-z0-9._:/@+-]+$/;

function formatValue(value: LogValue): string {
  if (value === null || value === undefined) return '-';
  if (typeof value !== 'string') return String(value);
  // JSON.stringify escapes quotes and control characters, so a value can
  // never forge a second log line.
  return BARE_VALUE.test(value) ? value : JSON.stringify(value);
}

export function formatLine(level: LogLevel, event: string, fields: LogFields = {}, at = new Date()): string {
  const parts = [at.toISOString(), level.toUpperCase(), formatValue(event)];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    parts.push(`${key}=${formatValue(value)}`);
  }
  return parts.join(' ');
}

export function createLogger(write: (line: string) => void = (line) => process.stdout.write(`${line}\n`)): Logger {
  const emit = (level: LogLevel) => (event: string, fields?: LogFields) => write(formatLine(level, event, fields));
  return { info: emit('info'), warn: emit('warn'), error: emit('error') };
}

export const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
