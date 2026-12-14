// End-to-end check of relay + phone through MCP, as Claude would use them.
//
//   LEDON_RELAY=http://localhost:8787 LEDON_PASSWORD=... node run.mjs
//
// It serves its own test site on LEDON_SITE_PORT (8788). The phone must reach that
// site at LEDON_SITE (default http://localhost:8788, e.g. via `adb reverse tcp:8788 tcp:8788`).
import http from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { connect } from './oauth.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const RELAY = process.env.LEDON_RELAY || 'http://localhost:8787';
const PASSWORD = process.env.LEDON_PASSWORD;
const SITE_PORT = Number(process.env.LEDON_SITE_PORT || 8788);
const SITE = process.env.LEDON_SITE || `http://localhost:${SITE_PORT}`;
const OUT = process.env.LEDON_E2E_OUT || path.join(os.tmpdir(), 'ledon-e2e');
const ONLY = process.env.LEDON_E2E_ONLY ? new RegExp(process.env.LEDON_E2E_ONLY, 'i') : null;
if (!PASSWORD) { console.error('Set LEDON_PASSWORD'); process.exit(2); }

const FIXTURE = await readFile(path.join(here, '../page-script/fixture.html'), 'utf8');
const PAGE2 = '<!doctype html><meta name="viewport" content="width=device-width"><title>Page two</title><h1>Second page</h1><p>Arrived.</p><a href="/fixture.html">Back to fixture</a>';
const site = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  if (p === '/fixture.html') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(FIXTURE); return; }
  if (p === '/page2.html') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE2); return; }
  if (p === '/slow.html') { setTimeout(() => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<title>Slow</title><p>Finally</p>'); }, 3000); return; }
  res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found');
});
await new Promise(r => site.listen(SITE_PORT, '127.0.0.1', r));
await mkdir(OUT, { recursive: true });

const results = [];
let client;

async function tool(name, args = {}) {
  const t0 = Date.now();
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
  const image = (r.content || []).find(c => c.type === 'image');
  return { text, image, isError: !!r.isError, ms: Date.now() - t0 };
}

function check(cond, msg) { if (!cond) throw new Error(msg); }
function refIn(text, pattern) {
  const m = new RegExp('\\[(e\\d+) ' + pattern).exec(text);
  check(m, `no ref /${pattern}/ in read_page output`);
  return m[1];
}

async function step(name, fn) {
  if (ONLY && !ONLY.test(name)) return;
  const t0 = Date.now();
  try {
    const note = await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`PASS ${name} (${Date.now() - t0} ms)${note ? ' — ' + note : ''}`);
  } catch (e) {
    results.push({ name, ok: false, ms: Date.now() - t0, error: e.message });
    console.log(`FAIL ${name} (${Date.now() - t0} ms): ${e.message}`);
  }
}

async function js(script) {
  const r = await tool('run_javascript', { script });
  check(!r.isError, `run_javascript failed: ${r.text}`);
  try { return JSON.parse(r.text.split('\n')[0]); } catch { return r.text; }
}

try {
  await step('oauth: discovery, registration, consent, token', async () => {
    const c = await connect(RELAY, PASSWORD);
    client = c.client;
    check(c.provider.tokens()?.access_token, 'no access token');
    check(c.provider.tokens()?.refresh_token, 'no refresh token');
    return c.consent ? `consent CSP: ${c.consent.csp.slice(0, 60)}…` : 'already authorised';
  });
  if (!client) throw new Error('cannot continue without a client');

  await step('tools/list has the 18 tools', async () => {
    const { tools } = await client.listTools();
    const names = tools.map(t => t.name).sort();
    const want = ['click', 'close_tab', 'go_back', 'go_forward', 'list_tabs', 'navigate', 'new_tab', 'phone_status', 'press_key', 'read_page', 'reload', 'run_javascript', 'screenshot', 'scroll', 'select_option', 'switch_tab', 'type_text', 'wait_for'];
    check(JSON.stringify(names) === JSON.stringify(want), `got ${names.join(',')}`);
    const ro = tools.filter(t => t.annotations?.readOnlyHint).map(t => t.name).sort();
    return `read-only: ${ro.join(', ')}`;
  });

  await step('phone_status: online', async () => {
    const r = await tool('phone_status');
    check(!r.isError, r.text);
    check(/online/i.test(r.text) || /Agent mode: on/.test(r.text), r.text);
    return r.text.split('\n').slice(0, 2).join(' | ');
  });

  await step('navigate to the fixture', async () => {
    const r = await tool('navigate', { url: `${SITE}/fixture.html` });
    check(!r.isError, r.text);
    check(r.text.includes('Ledon fixture'), r.text);
    return `${r.ms} ms`;
  });

  // Most checks below read page state through run_javascript, which the app ships switched off.
  const jsProbe = await tool('run_javascript', { script: 'return 1' });
  if (jsProbe.isError && /js_disabled/.test(jsProbe.text)) {
    console.log('STOP run_javascript is off on the phone. Turn on Ledon → Settings → Allow run_javascript for this test run (switch it off again afterwards).');
    process.exit(2);
  }

  let snap = '';
  await step('read_page full has inline refs and hides passwords', async () => {
    const r = await tool('read_page', { mode: 'full' });
    check(!r.isError, r.text);
    snap = r.text;
    check(/Paris is the capital of \[e\d+ link "France"/.test(snap), snap.slice(0, 500));
    check(!snap.includes('hunter2'), 'password leaked');
    check(/^Page: /m.test(snap) && /refs/.test(snap), 'header missing');
    return `${snap.length} chars`;
  });

  await step('read_page pagination', async () => {
    const r = await tool('read_page', { mode: 'full', max_chars: 1000 });
    check(/truncated/.test(r.text) && /offset=\d+/.test(r.text), r.text.slice(-300));
    const off = /offset=(\d+)/.exec(r.text)[1];
    const r2 = await tool('read_page', { mode: 'full', offset: Number(off), max_chars: 1000 });
    check(!r2.isError && r2.text.length > 100, r2.text);
  });

  let pxPerCss = 0;
  await step('screenshot returns a JPEG within Claude limits', async () => {
    const r = await tool('screenshot');
    check(!r.isError, r.text);
    check(r.image && /^image\/(jpeg|png)$/.test(r.image.mimeType), 'no image content');
    const buf = Buffer.from(r.image.data, 'base64');
    await writeFile(path.join(OUT, 'fixture.jpg'), buf);
    const m = /Screenshot (\d+)\D(\d+) px/.exec(r.text);
    check(m, r.text);
    const [w, h] = [Number(m[1]), Number(m[2])];
    check(Math.max(w, h) <= 1568 && w * h <= 1_100_000 + 5000, `${w}x${h} too big`);
    const k = /([\d.]+) screenshot px per CSS px/.exec(r.text);
    check(k, r.text);
    pxPerCss = Number(k[1]);
    return `${w}x${h}, ${(buf.length / 1024).toFixed(0)} KiB, saved ${path.join(OUT, 'fixture.jpg')}`;
  });

  await step('click by ref', async () => {
    const r = await tool('click', { ref: refIn(snap, 'button "Count"') });
    check(!r.isError, r.text);
    check(/Clicked button "Count"/.test(r.text), r.text);
    const n = await js("return document.getElementById('counter').dataset.n");
    check(n === '1', `counter ${n}`);
    return r.text.split('\n')[0];
  });

  await step('click by screenshot coordinates', async () => {
    check(pxPerCss > 0, 'no scale from screenshot');
    await js("document.getElementById('counter').scrollIntoView({block:'center'}); return 1");
    const p = await js("const r = document.getElementById('counter').getBoundingClientRect(); const v = visualViewport; return { x: (r.left + r.width / 2 - v.offsetLeft) * v.scale, y: (r.top + r.height / 2 - v.offsetTop) * v.scale };");
    const r = await tool('click', { x: Math.round(p.x * pxPerCss), y: Math.round(p.y * pxPerCss) });
    check(!r.isError, r.text);
    const n = await js("return document.getElementById('counter').dataset.n");
    check(n === '2', `counter ${n}; ${r.text}`);
    return r.text.split('\n')[0];
  });

  await step('type_text into a field, clear, and submit', async () => {
    let r = await tool('type_text', { ref: refIn(snap, 'textbox "Email"'), text: 'wrong@x.y' });
    check(!r.isError, r.text);
    r = await tool('type_text', { ref: refIn(snap, 'textbox "Email"'), text: 'me@example.com', clear: true });
    check(!r.isError && /Typed 14 characters/.test(r.text), r.text);
    const v = await js("return document.getElementById('email').value");
    check(v === 'me@example.com', `value ${v}`);
    r = await tool('type_text', { text: '', submit: true });
    check(!r.isError, r.text);
    const s = await js('return window.submitted || 0');
    check(s === 1, `submitted ${s}`);
  });

  await step('type_text into a password never echoes it', async () => {
    const r = await tool('type_text', { ref: refIn(snap, 'textbox "Password"'), text: 'S3cret!pass', clear: true });
    check(!r.isError, r.text);
    check(!r.text.includes('S3cret'), 'password echoed');
  });

  await step('type_text into contenteditable and React-style input', async () => {
    let r = await tool('type_text', { ref: refIn(snap, 'textbox "Notes"'), text: 'Rich note' });
    check(!r.isError, r.text);
    r = await tool('type_text', { ref: refIn(snap, 'textbox "Controlled"'), text: 'hello' });
    check(!r.isError, r.text);
    const v = await js("return [document.getElementById('editor').textContent, window.reactSaw[window.reactSaw.length - 1]]");
    check(v[0] === 'Rich note' && v[1] === 'hello', JSON.stringify(v));
  });

  await step('select_option', async () => {
    const r = await tool('select_option', { ref: refIn(snap, 'combobox "Country"'), label: 'France' });
    check(!r.isError && /Selected "France"/.test(r.text), r.text);
    const bad = await tool('select_option', { ref: refIn(snap, 'combobox "Country"'), label: 'Narnia' });
    check(bad.isError, 'expected an error');
  });

  await step('press_key Tab moves focus', async () => {
    await tool('type_text', { ref: refIn(snap, 'textbox "Email"'), text: '' });
    const r = await tool('press_key', { key: 'Tab' });
    check(!r.isError, r.text);
    const id = await js('return document.activeElement && document.activeElement.id');
    check(id === 'pw', `focus on ${id}`);
  });

  await step('scroll by direction and to a ref', async () => {
    await js('window.scrollTo(0, 0); return 1');
    let r = await tool('scroll', { direction: 'down', amount: 1 });
    check(!r.isError && /Scrolled down/.test(r.text), r.text);
    const y = await js('return window.scrollY');
    check(y > 300, `scrollY ${y}`);
    r = await tool('scroll', { ref: refIn(snap, 'button "Far button"') });
    check(!r.isError, r.text);
    const vis = await js("const r = document.getElementById('far').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight");
    check(vis === true, 'far button not in view');
  });

  await step('JS dialogs during a call are dismissed and reported', async () => {
    const r = await tool('click', { ref: refIn(snap, 'button "Ask"') });
    check(!r.isError, r.text);
    check(/Notes:.*confirm/i.test(r.text), r.text);
    const a = await js('return window.answer');
    check(a === false, `answer ${a}`);
  });

  await step('wait_for text, and timeout error', async () => {
    let r = await tool('wait_for', { text: 'Loaded marker', timeout_s: 5 });
    check(!r.isError, r.text);
    r = await tool('wait_for', { text: 'never-appears-xyz', timeout_s: 1 });
    check(r.isError && /timeout/i.test(r.text), r.text);
  });

  await step('link navigation, go_back, go_forward, reload', async () => {
    let r = await tool('click', { ref: refIn(snap, 'link "Next page"') });
    check(!r.isError && /page2\.html/.test(r.text), r.text);
    r = await tool('go_back');
    check(!r.isError && /fixture\.html/.test(r.text), r.text);
    r = await tool('go_forward');
    check(!r.isError && /page2\.html/.test(r.text), r.text);
    r = await tool('reload');
    check(!r.isError && /Page two|page2/.test(r.text), r.text);
  });

  await step('slow page load waits', async () => {
    const r = await tool('navigate', { url: `${SITE}/slow.html` });
    check(!r.isError && /Slow/.test(r.text) && r.ms >= 2500, `${r.ms} ms: ${r.text}`);
  });

  await step('tabs: new, list, switch, close', async () => {
    let r = await tool('new_tab', { url: `${SITE}/page2.html` });
    check(!r.isError && /Opened tab #(\d+)/.test(r.text), r.text);
    const newId = Number(/Opened tab #(\d+)/.exec(r.text)[1]);
    r = await tool('list_tabs');
    check(!r.isError && r.text.split('\n').filter(l => /#\d+/.test(l)).length >= 2, r.text);
    const other = [...r.text.matchAll(/#(\d+)/g)].map(m => Number(m[1])).find(id => id !== newId);
    r = await tool('switch_tab', { tab_id: other });
    check(!r.isError && new RegExp(`tab #${other}`).test(r.text), r.text);
    r = await tool('close_tab', { tab_id: newId });
    check(!r.isError && new RegExp(`Closed tab #${newId}`).test(r.text), r.text);
    r = await tool('switch_tab', { tab_id: 99999 });
    check(r.isError, 'switching to a missing tab must fail');
  });

  await step('navigation errors and rejected schemes', async () => {
    let r = await tool('navigate', { url: 'http://nonexistent.invalid/' });
    check(r.isError && /navigation_failed/.test(r.text), r.text);
    r = await tool('navigate', { url: 'javascript:alert(1)' });
    check(r.isError && /bad_args/.test(r.text), r.text);
    r = await tool('navigate', { url: 'file:///sdcard/' });
    check(r.isError && /bad_args/.test(r.text), r.text);
  });

  await step('search fallback in navigate', async () => {
    const r = await tool('navigate', { url: 'ledon mcp browser' });
    check(!r.isError || /navigation_failed/.test(r.text), r.text);
    return r.text.split('\n')[0];
  });

  await step('run_javascript returns values and reports errors', async () => {
    await tool('navigate', { url: `${SITE}/page2.html` });
    const v = await js('return { a: 1, t: document.title }');
    check(v.a === 1 && v.t === 'Page two', JSON.stringify(v));
    const p = await js('await new Promise(r => setTimeout(r, 300)); return 42');
    check(p === 42, `async ${p}`);
    const e = await tool('run_javascript', { script: "throw new Error('boom')" });
    check(e.isError && /js_error/.test(e.text) && /boom/.test(e.text), e.text);
  });

  await step('real site: example.com', async () => {
    const r = await tool('navigate', { url: 'https://example.com' });
    check(!r.isError, r.text);
    const p = await tool('read_page', { mode: 'interactive' });
    check(/link "/.test(p.text), p.text);
    return p.text.split('\n').slice(-1)[0];
  });
} finally {
  site.close();
  try { await client?.close(); } catch { /* ignore */ }
}

const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
for (const f of failed) console.log(`  FAIL ${f.name}: ${f.error}`);
process.exit(failed.length ? 1 : 0);
