/**
 * Pretend browser state for scripts/fake-phone.ts: answers every PROTOCOL.md
 * tool with plausible text in the phone's formats. Nothing here is real.
 */
import type { PhoneResult } from '../src/device/protocol.js';
import { renderPng, type Rect } from './png.js';

const CSS_W = 412;
const CSS_H = 915;
const DPR = 2.625;
const PAGE_HEIGHT = 2380;
const PHYS_W = Math.round(CSS_W * DPR);
const PHYS_H = Math.round(CSS_H * DPR);
/** PROTOCOL.md section 2: s = min(1, 1568 / max(W, H), sqrt(1_100_000 / (W*H))). */
const SCALE = Math.min(1, 1568 / Math.max(PHYS_W, PHYS_H), Math.sqrt(1_100_000 / (PHYS_W * PHYS_H)));
const IMG_W = Math.round(PHYS_W * SCALE);
const IMG_H = Math.round(PHYS_H * SCALE);
const SEARCH = 'https://duckduckgo.com/?q=';
const OPTIONS = ['India', 'Japan', 'Brazil'];

interface Element {
  readonly ref: string;
  readonly line: string;
  readonly description: string;
  readonly editable: boolean;
  readonly href?: string;
}

const ELEMENTS: readonly Element[] = [
  { ref: 'e1', line: '[e1 link "More information…" → https://www.iana.org/domains/example]', description: 'link "More information…"', editable: false, href: 'https://www.iana.org/domains/example' },
  { ref: 'e2', line: '[e2 searchbox "Search" (value="")]', description: 'searchbox "Search"', editable: true },
  { ref: 'e3', line: '[e3 button "Go"]', description: 'button "Go"', editable: false },
  { ref: 'e4', line: '[e4 combobox "Country" (value="India", 3 options)]', description: 'combobox "Country"', editable: false },
  { ref: 'e5', line: '[e5 checkbox "Remember me"]', description: 'checkbox "Remember me"', editable: false },
];

interface Tab {
  readonly id: number;
  history: string[];
  index: number;
}

type Args = Readonly<Record<string, unknown>>;

const ok = (text: string): PhoneResult => ({ ok: true, text });
const fail = (code: string, message: string): PhoneResult => ({ ok: false, error: { code, message } });
const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** Address-bar normalisation (PROTOCOL.md section 2, navigate). */
export function normalizeInput(input: string): string | undefined {
  const text = input.trim();
  const hostWithPort = /^[^\s/:]+:\d+(\/|$)/.test(text);
  if (!hostWithPort && /^[a-z][a-z0-9+.-]*:/i.test(text)) {
    if (text === 'about:blank') return text;
    return /^https?:\/\//i.test(text) && URL.canParse(text) ? new URL(text).href : undefined;
  }
  if (!/\s/.test(text) && (text.includes('.') || text.startsWith('localhost'))) {
    const local = /^(localhost|10\.0\.2\.2|10\.|192\.168\.|127\.)/.test(text);
    const url = `${local ? 'http' : 'https'}://${text}`;
    if (URL.canParse(url)) return new URL(url).href;
  }
  return `${SEARCH}${encodeURIComponent(text)}`;
}

function titleFor(url: string): string {
  if (!URL.canParse(url)) return '';
  const parsed = new URL(url);
  if (url.startsWith(SEARCH)) return `${parsed.searchParams.get('q') ?? ''} at DuckDuckGo`;
  if (parsed.hostname === 'example.com') return 'Example Domain';
  return parsed.hostname.replace(/^www\./, '');
}

function renderScreenshot(): string {
  const blue = [47, 111, 237] as const;
  const grey = [222, 226, 232] as const;
  const rects: Rect[] = [
    { x: 0, y: 0, w: IMG_W, h: 70, color: [241, 243, 244] },
    { x: 20, y: 16, w: IMG_W - 40, h: 38, color: [255, 255, 255] },
    { x: 40, y: 130, w: 420, h: 44, color: [32, 33, 36] },
    ...[0, 1, 2, 3, 4, 5].map((i): Rect => ({ x: 40, y: 220 + i * 40, w: IMG_W - 80 - (i % 3) * 90, h: 18, color: grey })),
    { x: 40, y: 500, w: IMG_W - 80, h: 56, color: [255, 255, 255] },
    { x: 40, y: 590, w: 180, h: 56, color: blue },
  ];
  return renderPng(IMG_W, IMG_H, [250, 250, 250], rects).toString('base64');
}

export class FakeBrowser {
  private readonly tabs: Tab[] = [{ id: 1, history: ['about:blank'], index: 0 }];
  private activeId = 1;
  private nextId = 2;
  private scrollY = 0;
  private readonly screenshotData = renderScreenshot();

  async handle(tool: string, args: Args, signal: AbortSignal): Promise<PhoneResult> {
    switch (tool) {
      case 'status': return this.status();
      case 'navigate': return this.navigate(args);
      case 'go_back': return this.go(-1);
      case 'go_forward': return this.go(1);
      case 'reload': return ok(`Loaded ${this.url()}\nTitle: ${this.title()}\n${this.pageLine()}`);
      case 'read_page': return this.readPage(args);
      case 'screenshot': return this.screenshot();
      case 'click': return this.click(args);
      case 'type_text': return this.typeText(args);
      case 'press_key': return ok(`Pressed ${str(args.key) ?? '?'}\n${this.pageLine()}`);
      case 'select_option': return this.selectOption(args);
      case 'scroll': return this.scroll(args);
      case 'wait_for': return this.waitFor(args, signal);
      case 'list_tabs': return ok(this.tabs.map((tab) => `${tab.id === this.activeId ? '*' : ' '} #${tab.id} · ${this.titleOf(tab)} · ${this.urlOf(tab)}`).join('\n'));
      case 'new_tab': return this.newTab(args);
      case 'switch_tab': return this.switchTab(args);
      case 'close_tab': return this.closeTab(args);
      case 'run_javascript': return this.runJavascript(args);
      default: return fail('unsupported', `The fake phone does not know the tool "${tool}".`);
    }
  }

  private active(): Tab {
    return this.tabs.find((tab) => tab.id === this.activeId) ?? (this.tabs[0] as Tab);
  }
  private urlOf(tab: Tab): string {
    return tab.history[tab.index] ?? 'about:blank';
  }
  private titleOf(tab: Tab): string {
    return titleFor(this.urlOf(tab)) || '(untitled)';
  }
  private url(): string {
    return this.urlOf(this.active());
  }
  private title(): string {
    return this.titleOf(this.active());
  }
  private pageLine(): string {
    return `Tab #${this.activeId} · ${this.title()} · ${this.url()}`;
  }

  private load(tab: Tab, url: string): void {
    tab.history = [...tab.history.slice(0, tab.index + 1), url];
    tab.index = tab.history.length - 1;
    this.scrollY = 0;
  }

  private status(): PhoneResult {
    return ok(
      [
        'Agent mode: on',
        'App: foreground · screen on',
        `Tabs: ${this.tabs.length} (active #${this.activeId})`,
        this.pageLine(),
        `Viewport: ${CSS_W}×${CSS_H} CSS px · DPR ${DPR.toFixed(2)} · screenshot ${IMG_W}×${IMG_H} px`,
        '(fake phone: nothing here is a real browser)',
      ].join('\n'),
    );
  }

  private navigate(args: Args): PhoneResult {
    const url = normalizeInput(str(args.url) ?? '');
    if (url === undefined) return fail('bad_args', 'Only http, https and about:blank URLs can be opened.');
    if (args.newTab === true) {
      const tab: Tab = { id: this.nextId++, history: [], index: -1 };
      this.tabs.push(tab);
      this.activeId = tab.id;
    }
    this.load(this.active(), url);
    return ok(`Loaded ${url}\nTitle: ${this.title()}\n${this.pageLine()}`);
  }

  private go(step: -1 | 1): PhoneResult {
    const tab = this.active();
    const target = tab.index + step;
    if (target < 0 || target >= tab.history.length) return fail('no_history', `There is no page to go ${step < 0 ? 'back' : 'forward'} to.`);
    tab.index = target;
    return ok(`Loaded ${this.url()}\nTitle: ${this.title()}\n${this.pageLine()}`);
  }

  private readPage(args: Args): PhoneResult {
    const interactive = args.mode === 'interactive';
    const lines = [`# ${this.title()}`];
    if (!interactive) lines.push('This page is served by the Ledon fake phone. Nothing here is real.', '- It has a link, a search box, a button and a dropdown.');
    lines.push(...ELEMENTS.map((element) => element.line));
    if (!interactive) lines.push('[image: Fake logo]');
    const body = lines.join('\n');
    const offset = Math.min(num(args.offset) ?? 0, body.length);
    const end = Math.min(body.length, offset + (num(args.maxChars) ?? 12_000));
    const truncated = end < body.length ? `\n…[truncated: showed chars ${offset}–${end} of ${body.length}; call read_page with offset=${end} for more]` : '';
    const header = `Page: ${this.title()} — ${this.url()}\nViewport: ${CSS_W}×${CSS_H} CSS px · scroll y ${this.scrollY} of ${PAGE_HEIGHT} · ${ELEMENTS.length} refs\n---\n`;
    return ok(header + body.slice(offset, end) + truncated);
  }

  private screenshot(): PhoneResult {
    const perCss = (IMG_W / CSS_W).toFixed(2);
    const text = `Screenshot ${IMG_W}×${IMG_H} px (viewport ${CSS_W}×${CSS_H} CSS px; ${perCss} screenshot px per CSS px). click/scroll x,y use these pixels.\n${this.pageLine()}`;
    return { ok: true, text, image: { data: this.screenshotData, mimeType: 'image/png' } };
  }

  private element(ref: unknown): Element | undefined {
    return ELEMENTS.find((element) => element.ref === ref);
  }

  private click(args: Args): PhoneResult {
    const ref = str(args.ref);
    const element = ref === undefined ? ELEMENTS[2] : this.element(ref);
    if (element === undefined) return fail('stale_ref', `No element ${ref} on this page. The page changed; call read_page again.`);
    if (element.href !== undefined) {
      this.load(this.active(), element.href);
      return ok(`Clicked ${element.description}\nNavigated to ${element.href}\n${this.pageLine()}`);
    }
    return ok(`Clicked ${element.description}\n${this.pageLine()}`);
  }

  private typeText(args: Args): PhoneResult {
    const element = args.ref === undefined ? ELEMENTS[1] : this.element(args.ref);
    if (element === undefined) return fail('stale_ref', `No element ${String(args.ref)} on this page. The page changed; call read_page again.`);
    if (!element.editable) return fail('not_editable', `${element.description} cannot take text.`);
    const text = str(args.text) ?? '';
    const lines = [`Typed ${[...text].length} characters into ${element.description}`];
    if (args.submit === true) {
      const url = `${SEARCH}${encodeURIComponent(text)}`;
      this.load(this.active(), url);
      lines.push('Pressed Enter', `Navigated to ${url}`);
    }
    return ok([...lines, this.pageLine()].join('\n'));
  }

  private selectOption(args: Args): PhoneResult {
    if (args.ref !== 'e4') return fail('bad_args', `${String(args.ref)} is not a dropdown on this page.`);
    const wanted = str(args.label) ?? str(args.value) ?? '';
    const match = OPTIONS.find((option) => option.toLowerCase() === wanted.toLowerCase());
    if (match === undefined) return fail('bad_args', `No option matches "${wanted}". Options: ${OPTIONS.join(', ')}.`);
    return ok(`Selected "${match}" in combobox "Country"\n${this.pageLine()}`);
  }

  private scroll(args: Args): PhoneResult {
    if (typeof args.ref === 'string') return ok(`Scrolled ${args.ref} into view\n${this.pageLine()}`);
    const direction = str(args.direction) ?? 'down';
    if (direction === 'left' || direction === 'right') return ok(`Already at the ${direction} edge\n${this.pageLine()}`);
    const delta = Math.round((num(args.amount) ?? 0.8) * CSS_H) * (direction === 'up' ? -1 : 1);
    const next = Math.max(0, Math.min(PAGE_HEIGHT - CSS_H, this.scrollY + delta));
    if (next === this.scrollY) return ok(`Already at the ${direction === 'up' ? 'top' : 'bottom'}\n${this.pageLine()}`);
    const moved = Math.abs(next - this.scrollY);
    this.scrollY = next;
    return ok(`Scrolled ${direction} ${moved} px; now at y ${next} of ${PAGE_HEIGHT} (viewport ${CSS_H})\n${this.pageLine()}`);
  }

  private async waitFor(args: Args, signal: AbortSignal): Promise<PhoneResult> {
    const seconds = num(args.timeoutS) ?? 10;
    const text = str(args.text);
    const selector = str(args.selector);
    if (text === undefined && selector === undefined) {
      await sleep(Math.min(seconds, 10) * 1000, signal);
      return ok(`Waited ${Math.min(seconds, 10)} s`);
    }
    const target = text !== undefined ? `"${text}"` : selector ?? '';
    const present = text !== undefined ? this.readPageText().includes(text.toLowerCase()) : ['body', 'h1', 'a', 'button', 'input', 'select'].includes(selector ?? '');
    await sleep(300, signal);
    if (present !== (args.gone === true)) return ok(args.gone === true ? `${target} gone after 0.3 s` : `Found ${target} after 0.3 s`);
    await sleep(seconds * 1000, signal);
    return fail('timeout', `Waited ${seconds} s but ${target} ${args.gone === true ? 'is still there' : 'did not appear'}.`);
  }

  private readPageText(): string {
    const result = this.readPage({});
    return result.ok ? result.text.toLowerCase() : '';
  }

  private newTab(args: Args): PhoneResult {
    const url = args.url === undefined ? 'about:blank' : normalizeInput(str(args.url) ?? '');
    if (url === undefined) return fail('bad_args', 'Only http, https and about:blank URLs can be opened.');
    const tab: Tab = { id: this.nextId++, history: [url], index: 0 };
    this.tabs.push(tab);
    this.activeId = tab.id;
    return ok(`Opened tab #${tab.id}\n${this.pageLine()}`);
  }

  private switchTab(args: Args): PhoneResult {
    const tab = this.tabs.find((candidate) => candidate.id === args.tabId);
    if (tab === undefined) return fail('no_such_tab', `There is no tab #${String(args.tabId)}. Call list_tabs.`);
    this.activeId = tab.id;
    return ok(`Switched to tab #${tab.id}\n${this.pageLine()}`);
  }

  private closeTab(args: Args): PhoneResult {
    const id = args.tabId === undefined ? this.activeId : args.tabId;
    const index = this.tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return fail('no_such_tab', `There is no tab #${String(id)}. Call list_tabs.`);
    this.tabs.splice(index, 1);
    if (this.tabs.length === 0) this.tabs.push({ id: this.nextId++, history: ['about:blank'], index: 0 });
    if (!this.tabs.some((tab) => tab.id === this.activeId)) this.activeId = (this.tabs[this.tabs.length - 1] as Tab).id;
    return ok(`Closed tab #${String(id)}\n${this.pageLine()}`);
  }

  private runJavascript(args: Args): PhoneResult {
    const script = str(args.script) ?? '';
    if (/document\.title/.test(script)) return ok(JSON.stringify(this.title()));
    return ok(JSON.stringify({ note: 'The fake phone does not run JavaScript.', scriptLength: script.length }));
  }
}
