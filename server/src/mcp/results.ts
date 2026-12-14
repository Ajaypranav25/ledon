/**
 * Turns phone results and relay state into MCP CallToolResults.
 */
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { PhoneSnapshot } from '../device/hub.js';
import { describeDevice, type PhoneResult } from '../device/protocol.js';

export function errorText(code: string, message: string): string {
  return `Error (${code}): ${message}`;
}

export function toCallToolResult(result: PhoneResult): CallToolResult {
  if (!result.ok) {
    return { isError: true, content: [{ type: 'text', text: errorText(result.error.code, result.error.message) }] };
  }
  const content: CallToolResult['content'] = [];
  if (result.text !== '' || result.image === undefined) {
    content.push({ type: 'text', text: result.text === '' ? 'Done.' : result.text });
  }
  if (result.image !== undefined) {
    content.push({ type: 'image', data: result.image.data, mimeType: result.image.mimeType });
  }
  return { content };
}

/** "just now", "42 s ago", "5 min ago", "3 h ago", "2 days ago" */
export function formatAgo(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s} s ago`;
  const min = Math.round(s / 60);
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

function at(time: number, now: number): string {
  return `${new Date(time).toISOString()} (${formatAgo(now - time)})`;
}

export const ASK_FOR_AGENT_MODE = 'Ask the user to open Ledon on their phone and turn on Agent mode, then try again.';

export function offlineStatusText(snapshot: PhoneSnapshot, now: number): string {
  const lines = ['The phone is offline: Ledon is not connected to the relay.'];
  if (snapshot.lastSeen !== undefined) {
    lines.push(`Last seen ${at(snapshot.lastSeen, now)}, device: ${describeDevice(snapshot.device)}.`);
  } else {
    lines.push('No phone has connected since the relay started.');
  }
  lines.push(ASK_FOR_AGENT_MODE);
  return lines.join('\n');
}

export function onlineStatusText(snapshot: PhoneSnapshot, now: number, live: PhoneResult): string {
  const lines = [`Phone: ${describeDevice(snapshot.device)}`];
  if (snapshot.connectedAt !== undefined) lines.push(`Connected to the relay since ${at(snapshot.connectedAt, now)}.`);
  if (live.ok) {
    lines.push(live.text.trim() === '' ? 'The phone sent no live status.' : live.text.trim());
  } else {
    lines.push(`Could not get live status from the phone: ${errorText(live.error.code, live.error.message)}`);
  }
  return lines.join('\n');
}
