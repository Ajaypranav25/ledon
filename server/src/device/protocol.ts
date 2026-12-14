/**
 * Phone ⇄ relay WebSocket protocol v1 (PROTOCOL.md section 1): frame types
 * and tolerant parsing of what the phone sends.
 */
import { cleanLabel } from '../text.js';

export const PROTOCOL_VERSION = 1;

export const CloseCode = {
  normal: 1000,
  goingAway: 1001,
  protocolError: 1002,
  replaced: 4001,
  unsupportedProtocol: 4002,
} as const;

export interface DeviceInfo {
  readonly name?: string;
  readonly manufacturer?: string;
  readonly model?: string;
  readonly android?: string;
  readonly sdk?: number;
  readonly app?: string;
}

export interface PhoneImage {
  readonly data: string;
  readonly mimeType: string;
}

export interface PhoneError {
  readonly code: string;
  readonly message: string;
}

export type PhoneResult =
  | { readonly ok: true; readonly text: string; readonly image?: PhoneImage }
  | { readonly ok: false; readonly error: PhoneError };

/** Codes the relay itself produces (never sent by the phone). */
export const RelayErrorCode = {
  phoneOffline: 'phone_offline',
  phoneDisconnected: 'phone_disconnected',
  relayTimeout: 'relay_timeout',
  cancelled: 'cancelled',
} as const;

export type PhoneFrame =
  | { readonly type: 'hello'; readonly protocol: unknown; readonly device: DeviceInfo }
  | { readonly type: 'result'; readonly id: string; readonly result: PhoneResult; readonly droppedImage: boolean }
  | { readonly type: 'ignored' };

const MAX_DEVICE_FIELD = 80;
const MAX_ERROR_MESSAGE = 4000;
const ERROR_CODE_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseDeviceInfo(value: unknown): DeviceInfo {
  if (!isRecord(value)) return {};
  const sdk = typeof value.sdk === 'number' && Number.isInteger(value.sdk) && value.sdk > 0 && value.sdk < 1000 ? value.sdk : undefined;
  const info: Record<string, string | number> = {};
  for (const key of ['name', 'manufacturer', 'model', 'android', 'app'] as const) {
    const cleaned = cleanLabel(value[key], MAX_DEVICE_FIELD);
    if (cleaned !== undefined) info[key] = cleaned;
  }
  if (sdk !== undefined) info.sdk = sdk;
  return info as DeviceInfo;
}

function parseImage(value: unknown): PhoneImage | undefined {
  if (!isRecord(value)) return undefined;
  const { data, mimeType } = value;
  if (typeof data !== 'string' || typeof mimeType !== 'string') return undefined;
  if (!IMAGE_MIME_TYPES.has(mimeType) || data.length === 0 || !BASE64_PATTERN.test(data)) return undefined;
  return { data, mimeType };
}

function parseError(value: unknown): PhoneError {
  if (!isRecord(value)) return { code: 'internal', message: 'The phone reported an error without details.' };
  const code = typeof value.code === 'string' && ERROR_CODE_PATTERN.test(value.code) ? value.code : 'internal';
  const message =
    typeof value.message === 'string' && value.message.trim() !== ''
      ? value.message.slice(0, MAX_ERROR_MESSAGE)
      : 'The phone reported an error without details.';
  return { code, message };
}

function parseResult(frame: Record<string, unknown>): PhoneFrame {
  if (typeof frame.id !== 'string' || frame.id === '') return { type: 'ignored' };
  if (frame.ok !== true) return { type: 'result', id: frame.id, result: { ok: false, error: parseError(frame.error) }, droppedImage: false };
  const text = typeof frame.text === 'string' ? frame.text : '';
  const image = parseImage(frame.image);
  const droppedImage = frame.image !== undefined && frame.image !== null && image === undefined;
  const result: PhoneResult = image ? { ok: true, text, image } : { ok: true, text };
  return { type: 'result', id: frame.id, result, droppedImage };
}

/**
 * Parses one text frame from the phone. Returns null for malformed JSON or a
 * non-object, `{type: "ignored"}` for unknown or unusable frames.
 */
export function parsePhoneFrame(raw: string): PhoneFrame | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  switch (value.type) {
    case 'hello':
      return { type: 'hello', protocol: value.protocol, device: parseDeviceInfo(value.device) };
    case 'result':
      return parseResult(value);
    default:
      return { type: 'ignored' };
  }
}

/** "Pixel 8 (Google GKWS6 · Android 15 / SDK 35 · Ledon 0.1.0)" */
export function describeDevice(device: DeviceInfo | undefined): string {
  if (!device) return 'unknown device';
  const name = device.name ?? device.model ?? 'Android phone';
  const details: string[] = [];
  const hardware = [device.manufacturer, device.model].filter((part): part is string => part !== undefined && part !== name);
  if (hardware.length > 0) details.push(hardware.join(' '));
  if (device.android !== undefined || device.sdk !== undefined) {
    details.push(
      [device.android !== undefined ? `Android ${device.android}` : undefined, device.sdk !== undefined ? `SDK ${device.sdk}` : undefined]
        .filter(Boolean)
        .join(' / '),
    );
  }
  if (device.app !== undefined) details.push(`Ledon ${device.app}`);
  return details.length > 0 ? `${name} (${details.join(' · ')})` : name;
}

export function relayError(code: string, message: string): PhoneResult {
  return { ok: false, error: { code, message } };
}
