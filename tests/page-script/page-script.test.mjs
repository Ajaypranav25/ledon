// Runs the Ledon page script in real headless Chrome (phone emulation) through the
// exact wrapper the Android app evaluates (PROTOCOL.md section 3).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chromium } from 'playwright-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = await readFile(path.join(here, '../../android/app/src/main/assets/ledon-agent.js'), 'utf8');
const FIXTURE = await readFile(path.join(here, 'fixture.html'), 'utf8');

let browser;
let page;

function wrapper(method, args) {
  return `(function () {\n${SCRIPT}\n  try { return JSON.stringify({ ok: true, value: LEDON.${method}(${JSON.stringify(args)}) }); }\n  catch (e) { return JSON.stringify({ ok: false, error: String((e && e.message) || e) }); }\n})()`;
}

async function call(method, args = {}) {
  const raw = await page.evaluate(wrapper(method, args));
  assert.equal(typeof raw, 'string', 'wrapper must return a JSON string');
  const res = JSON.parse(raw);
  if (!res.ok) throw new Error(res.error);
  return res.value;
}

async function callErr(method, args = {}) {
  const res = JSON.parse(await page.evaluate(wrapper(method, args)));
  assert.equal(res.ok, false, `${method} should fail`);
  return res.error;
}

function refOf(text, pattern) {
  const m = new RegExp('\\[(e\\d+) ' + pattern).exec(text);
  assert.ok(m, `no ref matching /${pattern}/ in:\n${text}`);
  return m[1];
}

before(async () => {
  const launch = process.env.LEDON_CHROME
    ? { executablePath: process.env.LEDON_CHROME }
    : { channel: 'chrome' };
  browser = await chromium.launch({ headless: true, ...launch });
});

after(async () => { await browser?.close(); });

beforeEach(async () => {
  const ctx = await browser.newContext({
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 2.625,
    isMobile: true,
    hasTouch: true,
  });
  page = await ctx.newPage();
  await page.route('http://ledon.test/**', r => r.fulfill({ body: FIXTURE, contentType: 'text/html' }));
  await page.route('http://other.test/**', r => r.fulfill({ body: '<button>Cross button</button>', contentType: 'text/html' }));
  await page.goto('http://ledon.test/fixture.html');
  await page.waitForFunction(() => !!customElements.get('custom-card'));
});

test('full snapshot renders text, structure and refs', async () => {
  const { text, refCount, url, title } = await call('snapshot', { mode: 'full' });
  assert.equal(url, 'http://ledon.test/fixture.html');
  assert.equal(title, 'Ledon fixture');
  assert.ok(refCount > 15, `refCount ${refCount}`);
  const lines = text.split('\n');
  assert.match(text, /^# Fixture \[e\d+ link "home" → #top\]$/m);
  assert.match(text, /^Paris is the capital of \[e\d+ link "France" → \/wiki\/France\] and \[e\d+ link "elsewhere" → https:\/\/example\.org\/x\?y=1\] \.$/m);
  assert.ok(lines.includes('Line one') && lines.includes('Line two'));
  assert.ok(lines.includes('- First item'));
  assert.ok(lines.includes('- Second item'));
  assert.ok(lines.includes('  - Nested item'), text);
  assert.ok(lines.includes('Name | Qty') && lines.includes('Apples | 3'), text);
  assert.match(text, /\[image: Company logo\]/);
  assert.match(text, /\[e\d+ textbox "Email" \(type=email, required, value=""\)\]/);
  assert.match(text, /\[e\d+ textbox "Password" \(type=password, value=•••\)\]/);
  assert.ok(!text.includes('hunter2'), 'password value leaked');
  assert.match(text, /\[e\d+ checkbox "Remember me" \(checked\)\]/);
  assert.match(text, /\[e\d+ radio "Basic plan"\]/);
  assert.match(text, /\[e\d+ combobox "Country" \(value="Choose…", 4 options\)\]/);
  assert.match(text, /\[e\d+ textbox "Message" \(multiline, value=""\)\]/);
  assert.match(text, /\[e\d+ button "Sign in"\]/);
  assert.match(text, /\[e\d+ textbox "Notes" \(rich, value=""\)\]/);
  assert.match(text, /\[e\d+ clickable "Settings"\]/);
  assert.match(text, /\[e\d+ link "Inner link" → \/inner\]/);
  assert.ok(!/clickable "Inner link"/.test(text), 'container with a real link must not be a clickable');
  assert.match(text, /\[e\d+ clickable "Focusable tile"\]/);
  assert.match(text, /\[e\d+ button "More" \(collapsed\)\]/);
  assert.match(text, /\[e\d+ button "Count"\]/);
  for (const hidden of ['Secret details text', 'Hidden by display', 'Hidden by aria', 'Hidden by visibility', 'Hidden attribute', 'csrf']) {
    assert.ok(!text.includes(hidden), `should not include ${hidden}`);
  }
  assert.ok(lines.includes('Shadow text'), 'open shadow root text');
  assert.match(text, /\[e\d+ button "Shadow button"\]/);
  assert.match(text, /\[e\d+ button "Frame button"\]/);
  assert.ok(lines.includes('Frame text'));
  assert.ok(lines.includes('[iframe: cross-origin http://other.test (not readable)]'), text);
  assert.ok(!text.includes('Cross button'));
});

test('refs are stable across snapshots and interactive mode lists only refs and headings', async () => {
  const a = await call('snapshot', { mode: 'full' });
  const b = await call('snapshot', { mode: 'interactive' });
  assert.equal(refOf(a.text, 'link "France"'), refOf(b.text, 'link "France"'));
  assert.equal(a.refCount, b.refCount);
  assert.ok(!b.text.includes('Paris is the capital'));
  for (const line of b.text.split('\n')) {
    assert.match(line, /^(\[e\d+ |#+ )/, `unexpected interactive line: ${line}`);
  }
  assert.match(b.text, /^# Fixture \[e\d+ link "home" → #top\]$/m);
});

test('pageInfo reports viewport, scroll and focus', async () => {
  const info = await call('pageInfo');
  assert.equal(info.innerWidth, 412);
  assert.equal(info.dpr, 2.625);
  assert.equal(info.vvScale, 1);
  assert.equal(info.readyState, 'complete');
  assert.equal(info.focused, null);
  assert.ok(info.scrollHeight > 2400);
  await page.focus('#email');
  assert.equal((await call('pageInfo')).focused, 'textbox "Email"');
});

test('locate scrolls far elements into view and reports a centre inside the viewport', async () => {
  const { text } = await call('snapshot', { mode: 'interactive' });
  const far = refOf(text, 'button "Far button"');
  const before = await call('locate', { ref: far, scroll: false });
  assert.equal(before.found, true);
  assert.equal(before.inViewport, false);
  const loc = await call('locate', { ref: far, scroll: true });
  assert.equal(loc.inViewport, true);
  assert.ok(loc.x > 0 && loc.x < 412 && loc.y > 0 && loc.y < 915, JSON.stringify(loc));
  assert.equal(loc.description, 'button "Far button"');
  assert.equal(loc.obscuredBy, null);
  // The point it reports really is the element.
  const hitId = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.id, [loc.x, loc.y]);
  assert.equal(hitId, 'far');
});

test('locate reports what covers an element', async () => {
  const { text } = await call('snapshot', { mode: 'interactive' });
  const home = refOf(text, 'link "home"');
  await page.evaluate(() => { document.getElementById('overlay').style.display = 'block'; window.scrollTo(0, 0); });
  const loc = await call('locate', { ref: home, scroll: true });
  assert.equal(loc.obscuredBy, 'div "Overlay banner"');
});

test('stale refs fail clearly', async () => {
  const { text } = await call('snapshot', { mode: 'interactive' });
  const count = refOf(text, 'button "Count"');
  await page.evaluate(() => document.getElementById('counter').remove());
  assert.deepEqual(await call('locate', { ref: count, scroll: true }), { found: false });
  assert.match(await callErr('click', { ref: count }), /^stale_ref: no element e\d+/);
  assert.match(await callErr('click', { ref: 'e99999' }), /stale_ref/);
});

test('JS click works on buttons, cursor-pointer divs, shadow DOM and same-origin frames', async () => {
  const { text } = await call('snapshot', { mode: 'interactive' });
  assert.deepEqual(await call('click', { ref: refOf(text, 'button "Count"') }), { description: 'button "Count"' });
  assert.equal(await page.evaluate(() => document.getElementById('counter').dataset.n), '1');
  await call('click', { ref: refOf(text, 'clickable "Settings"') });
  assert.equal(await page.evaluate(() => window.settingsClicked), true);
  await call('click', { ref: refOf(text, 'button "Shadow button"') });
  assert.equal(await page.evaluate(() => window.shadowClicked), true);
  await page.evaluate(() => {
    const d = document.getElementById('same').contentDocument;
    d.getElementById('fb').addEventListener('click', () => { window.parent.frameClicked = true; });
  });
  await call('click', { ref: refOf(text, 'button "Frame button"') });
  assert.equal(await page.evaluate(() => window.frameClicked), true);
});

test('click and describeAt by coordinates hit the element under the point', async () => {
  const { text } = await call('snapshot', { mode: 'interactive' });
  const loc = await call('locate', { ref: refOf(text, 'button "Count"'), scroll: true });
  const at = await call('describeAt', { x: loc.x, y: loc.y });
  assert.equal(at.description, 'button "Count"');
  assert.equal(at.ref, refOf(text, 'button "Count"'));
  assert.equal(at.editable, false);
  assert.deepEqual(await call('click', { x: loc.x, y: loc.y }), { description: 'button "Count"' });
  assert.equal(await page.evaluate(() => document.getElementById('counter').dataset.n), '1');
  // Inside an iframe: the point maps through the frame offset.
  const fb = await call('locate', { ref: refOf(text, 'button "Frame button"'), scroll: true });
  assert.equal((await call('describeAt', { x: fb.x, y: fb.y })).description, 'button "Frame button"');
});

test('focus and type fill fields, honour clear, and never echo passwords', async () => {
  const { text } = await call('snapshot', { mode: 'interactive' });
  const email = refOf(text, 'textbox "Email"');
  assert.deepEqual(await call('focus', { ref: email }), { description: 'textbox "Email"', editable: true });
  assert.deepEqual(await call('type', { text: 'a@b.co', clear: false }), { description: 'textbox "Email"', length: 6 });
  assert.equal(await page.inputValue('#email'), 'a@b.co');
  await call('type', { text: 'x@y.org', clear: true });
  assert.equal(await page.inputValue('#email'), 'x@y.org');
  await call('focus', { ref: refOf(text, 'textbox "Password"') });
  const pw = await call('type', { text: 'secret', clear: true });
  assert.ok(!JSON.stringify(pw).includes('secret'));
  assert.equal(await page.inputValue('#pw'), 'secret');
  await call('focus', { ref: refOf(text, 'textbox "Message"') });
  await call('type', { text: 'line', clear: false });
  assert.equal(await page.inputValue('#msg'), 'line');
});

test('typing reaches React-style controlled inputs', async () => {
  const { text } = await call('snapshot', { mode: 'interactive' });
  await call('focus', { ref: refOf(text, 'textbox "Controlled"') });
  await call('type', { text: 'hello', clear: false });
  assert.equal(await page.inputValue('#controlled'), 'hello');
  const saw = await page.evaluate(() => window.reactSaw);
  assert.ok(saw.length > 0 && saw[saw.length - 1] === 'hello', JSON.stringify(saw));
});

test('typing into contenteditable and refusing non-editable targets', async () => {
  const { text } = await call('snapshot', { mode: 'interactive' });
  await call('focus', { ref: refOf(text, 'textbox "Notes"') });
  await call('type', { text: 'Rich text', clear: false });
  assert.equal(await page.evaluate(() => document.getElementById('editor').textContent), 'Rich text');
  await page.evaluate(() => document.activeElement.blur());
  assert.match(await callErr('type', { text: 'x', clear: false }), /^not_editable: nothing is focused/);
  const focusBtn = await call('focus', { ref: refOf(text, 'button "Count"') });
  assert.equal(focusBtn.editable, false);
  assert.match(await callErr('type', { text: 'x', clear: false }), /^not_editable: button "Count"/);
});

test('selectOption matches by value, exact, case-insensitive and partial label', async () => {
  const { text } = await call('snapshot', { mode: 'interactive' });
  const country = refOf(text, 'combobox "Country"');
  await page.evaluate(() => { window.changes = 0; document.getElementById('country').addEventListener('change', () => window.changes++); });
  assert.deepEqual(await call('selectOption', { ref: country, label: 'france' }),
    { description: 'combobox "Country"', label: 'France', value: 'fr' });
  assert.equal(await page.inputValue('#country'), 'fr');
  assert.equal((await call('selectOption', { ref: country, value: 'in' })).label, 'India');
  assert.equal((await call('selectOption', { ref: country, label: 'Ind' })).value, 'in');
  assert.equal(await page.evaluate(() => window.changes), 3);
  assert.match(await callErr('selectOption', { ref: country, label: 'United States' }), /^bad_args: option "United States" is disabled/);
  assert.match(await callErr('selectOption', { ref: country, label: 'Narnia' }), /^bad_args: no option matching label "Narnia"; options: "Choose…", "India", "France", "United States"/);
  const snap = await call('snapshot', { mode: 'interactive' });
  assert.match(snap.text, /combobox "Country" \(value="India", 4 options\)/);
  assert.match(await callErr('selectOption', { ref: refOf(text, 'button "Count"'), label: 'x' }), /^bad_args: not a native select/);
  assert.match(await callErr('click', { x: -50, y: -50 }), /^bad_args: nothing at -50,-50/);
});

test('scroll moves the page or the scrollable element under a point', async () => {
  const r = await call('scroll', { dx: 0, dy: 500 });
  assert.equal(r.target, 'page');
  assert.equal(r.moved, true);
  assert.equal(r.scrollY, 500);
  assert.equal(r.clientHeight, 915);
  await page.evaluate(() => document.getElementById('scroller').scrollIntoView({ block: 'center' }));
  const box = await page.evaluate(() => {
    const b = document.getElementById('scroller').getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  });
  const inner = await call('scroll', { dx: 0, dy: 80, x: box.x, y: box.y });
  assert.equal(inner.moved, true);
  assert.equal(inner.scrollY, 80);
  assert.match(inner.target, /^div "r1/);
  await page.evaluate(() => window.scrollTo(0, 0));
  const up = await call('scroll', { dx: 0, dy: -300 });
  assert.equal(up.moved, false);
});

test('check matches visible text and selectors, and inverts with gone', async () => {
  assert.equal((await call('check', { text: 'loaded   MARKER' })).matched, true);
  assert.equal((await call('check', { text: 'Secret details text' })).matched, false);
  assert.equal((await call('check', { text: 'Nope', gone: true })).matched, true);
  assert.equal((await call('check', { selector: '#counter' })).matched, true);
  assert.equal((await call('check', { selector: '#overlay' })).matched, false, 'display:none is not shown');
  assert.equal((await call('check', { selector: 'button', text: 'sign in' })).matched, true);
  assert.equal((await call('check', { selector: 'button', text: 'nothing like it' })).matched, false);
  assert.match(await callErr('check', { selector: '##' }), /^bad_args: invalid CSS selector/);
});

test('key fallback submits forms, tabs and toggles', async () => {
  const { text } = await call('snapshot', { mode: 'interactive' });
  await call('focus', { ref: refOf(text, 'textbox "Email"') });
  // Enter on an invalid required field must not submit (requestSubmit validates, like a real key).
  await call('key', { key: 'Enter' });
  assert.equal(await page.evaluate(() => window.submitted), undefined);
  await call('type', { text: 'a@b.co', clear: true });
  assert.deepEqual(await call('key', { key: 'Enter' }), { description: 'textbox "Email"' });
  assert.equal(await page.evaluate(() => window.submitted), 1);
  await call('key', { key: 'Tab' });
  assert.equal(await page.evaluate(() => document.activeElement.id), 'pw');
  await call('focus', { ref: refOf(text, 'checkbox "Remember me"') });
  await call('key', { key: 'Space' });
  assert.equal(await page.evaluate(() => document.getElementById('remember').checked), false);
  await page.evaluate(() => document.activeElement.blur());
  await call('key', { key: 'End' });
  assert.ok(await page.evaluate(() => window.scrollY) > 1000);
  assert.match(await callErr('key', { key: 'F13' }), /^bad_args: unknown key/);
});

test('the script is self-contained and re-evaluable (no globals besides the registry)', async () => {
  await call('snapshot', { mode: 'full' });
  await call('snapshot', { mode: 'full' });
  const leaked = await page.evaluate(() => ({
    ledon: typeof window.LEDON,
    enumerable: Object.keys(window).includes('__ledon_v1'),
    registry: typeof window.__ledon_v1,
  }));
  assert.deepEqual(leaked, { ledon: 'undefined', enumerable: false, registry: 'object' });
});
