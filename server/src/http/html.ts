/**
 * Minimal server-rendered HTML: escaping, a shared page shell (no external
 * assets), and the security headers every HTML response carries.
 */
import type { Response } from 'express';

const ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ESCAPES[ch] ?? ch);
}

export interface CspOptions {
  /** Extra origins the page may submit forms to (besides 'self'). */
  readonly formActionOrigins?: readonly string[];
  /** Whether the page has a form at all. */
  readonly hasForm?: boolean;
}

export function contentSecurityPolicy(options: CspOptions = {}): string {
  const formAction = options.hasForm ? ["'self'", ...(options.formActionOrigins ?? [])].join(' ') : "'none'";
  return `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; frame-ancestors 'none'; base-uri 'none'`;
}

export function sendHtml(res: Response, status: number, html: string, csp: CspOptions = {}): void {
  res.status(status);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Security-Policy', contentSecurityPolicy(csp));
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.send(html);
}

const STYLE = `
:root { color-scheme: light dark; --accent: #2f6fed; --muted: #6b7280; --danger: #c0392b; }
* { box-sizing: border-box; }
body { margin: 0; font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; display: flex; justify-content: center; padding: 32px 16px; }
main { width: 100%; max-width: 440px; }
h1 { font-size: 1.4rem; margin: 0 0 16px; }
p { margin: 0 0 14px; }
.small { font-size: .875rem; color: var(--muted); }
.error { color: var(--danger); font-weight: 600; }
.destination { padding: 12px 14px; border: 1px solid #9ca3af; border-radius: 8px; }
.destination span { display: block; }
.host { font-size: 1.4rem; font-weight: 700; word-break: break-all; }
.warning { padding: 12px 14px; border-left: 4px solid var(--danger); border-radius: 4px; background: rgba(192,57,43,.12); }
code { font-size: .9em; padding: 1px 4px; border-radius: 4px; background: rgba(127,127,127,.15); word-break: break-all; }
label { display: block; font-weight: 600; margin: 18px 0 6px; }
input[type=password] { width: 100%; padding: 10px 12px; font: inherit; border: 1px solid #9ca3af; border-radius: 8px; }
.buttons { display: flex; gap: 12px; margin: 18px 0; }
button { flex: 1; padding: 11px 14px; font: inherit; font-weight: 600; border-radius: 8px; border: 1px solid #9ca3af; background: transparent; color: inherit; cursor: pointer; }
button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
`;

export function pageShell(title: string, body: string): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex">',
    `<title>${escapeHtml(title)}</title>`,
    `<style>${STYLE}</style>`,
    '</head>',
    `<body><main>${body}</main></body>`,
    '</html>',
  ].join('\n');
}

export function messagePage(title: string, message: string): string {
  return pageShell(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>`);
}

export function homePage(publicUrl: string): string {
  const mcpUrl = `${publicUrl}/mcp`;
  return pageShell(
    'Ledon relay',
    [
      '<h1>Ledon relay</h1>',
      `<p>Add <code>${escapeHtml(mcpUrl)}</code> to Claude as a custom connector.</p>`,
      '<p class="small">This server relays Claude\'s browser actions to the Ledon app. It has no pages of its own.</p>',
    ].join(''),
  );
}
