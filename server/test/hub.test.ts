import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { DeviceHubOptions } from '../src/device/hub.js';
import {
  DEVICE_TOKEN,
  TEST_DEVICE,
  TestPhone,
  captureLogger,
  eventually,
  sleep,
  startHub,
  startRelay,
  upgradeStatus,
  type PhoneOptions,
  type RunningHub,
} from './helpers.js';

let running: RunningHub | undefined;
const phones: TestPhone[] = [];

async function hubWith(options: Partial<DeviceHubOptions> = {}): Promise<RunningHub> {
  running = await startHub(options);
  return running;
}

async function connectPhone(url: string, options?: PhoneOptions): Promise<TestPhone> {
  const phone = await TestPhone.connect(url, options);
  phones.push(phone);
  return phone;
}

afterEach(async () => {
  for (const phone of phones.splice(0)) phone.ws.terminate();
  await running?.close();
  running = undefined;
});

describe('DeviceHub handshake and auth', () => {
  it('answers 401 without a token or with a wrong one, and upgrades with the right one', async () => {
    const { url } = await hubWith();
    expect(await upgradeStatus(url)).toBe(401);
    expect(await upgradeStatus(url, { Authorization: 'Bearer wrong-token-wrong-token-wrong' })).toBe(401);
    expect(await upgradeStatus(url, { Authorization: DEVICE_TOKEN })).toBe(401);
    expect(await upgradeStatus(url, { Authorization: `Bearer ${DEVICE_TOKEN}` })).toBe(101);
  });

  it('sends welcome, then goes online with the device from hello', async () => {
    const { hub, url } = await hubWith();
    expect(hub.snapshot().online).toBe(false);
    const phone = await connectPhone(url);
    expect(phone.frames[0]).toEqual({ type: 'welcome', protocol: 1, server: 'ledon-relay/0.1.0' });
    await eventually(() => hub.snapshot().online);
    expect(hub.snapshot().device).toEqual(TEST_DEVICE);
    expect(hub.snapshot().connectedAt).toBeTypeOf('number');
  });

  it('closes with 4002 when hello names another protocol version', async () => {
    const { hub, url } = await hubWith();
    const phone = await connectPhone(url, { protocol: 2 });
    expect((await phone.closed).code).toBe(4002);
    expect(hub.snapshot().online).toBe(false);
  });

  it('refuses an address after too many wrong tokens, even with the right one, until the window passes', async () => {
    let clock = Date.now();
    const logger = captureLogger();
    const { url } = await hubWith({ authFailureLimit: 3, authFailureWindowMs: 60_000, now: () => clock, logger });
    const wrong = { Authorization: 'Bearer wrong-token-wrong-token-wrong' };
    for (let attempt = 0; attempt < 3; attempt += 1) expect(await upgradeStatus(url, wrong)).toBe(401);
    expect(await upgradeStatus(url, { Authorization: `Bearer ${DEVICE_TOKEN}` })).toBe(401);
    expect(await upgradeStatus(url, wrong)).toBe(401);
    expect(logger.lines.filter((line) => line.includes('phone_auth_'))).toHaveLength(3);
    expect(logger.lines.join('\n')).toContain('phone_auth_throttled');
    clock += 60_000;
    expect(await upgradeStatus(url, { Authorization: `Bearer ${DEVICE_TOKEN}` })).toBe(101);
  });

  it('counts wrong tokens per client address behind a trusted proxy', async () => {
    const relay = await startRelay({ hub: { authFailureLimit: 2 } });
    try {
      const wrong = { Authorization: 'Bearer wrong-token-wrong-token-wrong', 'X-Forwarded-For': '203.0.113.7' };
      for (let attempt = 0; attempt < 2; attempt += 1) expect(await upgradeStatus(relay.wsUrl, wrong)).toBe(401);
      expect(await upgradeStatus(relay.wsUrl, { Authorization: `Bearer ${DEVICE_TOKEN}`, 'X-Forwarded-For': '203.0.113.7' })).toBe(401);
      expect(await upgradeStatus(relay.wsUrl, { Authorization: `Bearer ${DEVICE_TOKEN}`, 'X-Forwarded-For': '198.51.100.9' })).toBe(101);
    } finally {
      await relay.close();
    }
  });

  it('survives a hello whose protocol is an object that cannot become text', async () => {
    const { hub, url } = await hubWith();
    const odd = await connectPhone(url, { protocol: { toString: 'not a function' } });
    expect((await odd.closed).code).toBe(4002);
    const phone = await connectPhone(url);
    phone.answer(() => ({ ok: true, text: 'still up' }));
    expect(await hub.call('list_tabs', {}, 10_000)).toEqual({ ok: true, text: 'still up' });
  });

  it('does not route calls to a connection that has not sent hello', async () => {
    const { hub, url } = await hubWith({ reconnectWaitMs: 150 });
    await connectPhone(url, { hello: false });
    const result = await hub.call('list_tabs', {}, 10_000);
    expect(result).toMatchObject({ ok: false, error: { code: 'phone_offline' } });
    expect(phones[0]?.calls()).toHaveLength(0);
  });
});

describe('DeviceHub calls', () => {
  it('routes a call to the phone and the result back', async () => {
    const { hub, url } = await hubWith();
    const phone = await connectPhone(url);
    phone.answer((call) => ({ ok: true, text: `Clicked ${String((call.args as Record<string, unknown>).ref)}` }));
    expect(await hub.call('click', { ref: 'e1' }, 20_000)).toEqual({ ok: true, text: 'Clicked e1' });
    const call = phone.calls()[0];
    expect(call).toMatchObject({ type: 'call', tool: 'click', args: { ref: 'e1' }, timeoutMs: 20_000 });
    expect(String(call?.id)).toMatch(/^c_[A-Za-z0-9_-]+$/);
  });

  it('passes an image through and drops an invalid one', async () => {
    const { hub, url } = await hubWith();
    const phone = await connectPhone(url);
    const image = { data: 'iVBORw0KGgo=', mimeType: 'image/png' };
    phone.answer((call) =>
      (call.args as Record<string, unknown>).bad
        ? { ok: true, text: 'shot', image: { data: 'not base64!', mimeType: 'image/png' } }
        : { ok: true, text: 'shot', image },
    );
    expect(await hub.call('screenshot', {}, 20_000)).toEqual({ ok: true, text: 'shot', image });
    expect(await hub.call('screenshot', { bad: true }, 20_000)).toEqual({ ok: true, text: 'shot' });
  });

  it('returns phone errors with their code and sanitizes unknown shapes', async () => {
    const { hub, url } = await hubWith();
    const phone = await connectPhone(url);
    phone.answer((call) =>
      call.tool === 'click'
        ? { ok: false, error: { code: 'stale_ref', message: 'No element e12 on this page.' } }
        : { ok: false, error: { code: 'Not A Code!', message: '' } },
    );
    expect(await hub.call('click', { ref: 'e12' }, 20_000)).toEqual({
      ok: false,
      error: { code: 'stale_ref', message: 'No element e12 on this page.' },
    });
    expect(await hub.call('go_back', {}, 35_000)).toMatchObject({ ok: false, error: { code: 'internal' } });
  });

  it('fails with relay_timeout after timeoutMs + grace and sends cancel to the phone', async () => {
    const { hub, url } = await hubWith({ timeoutGraceMs: 50 });
    const phone = await connectPhone(url);
    const started = Date.now();
    const result = await hub.call('read_page', {}, 100);
    expect(Date.now() - started).toBeGreaterThanOrEqual(140);
    expect(result).toMatchObject({ ok: false, error: { code: 'relay_timeout' } });
    const call = await phone.next('call');
    expect(await phone.next('cancel')).toEqual({ type: 'cancel', id: call.id });
  });

  it('ignores late and unknown results', async () => {
    const { hub, url } = await hubWith({ timeoutGraceMs: 10 });
    const phone = await connectPhone(url);
    expect(await hub.call('read_page', {}, 20)).toMatchObject({ ok: false, error: { code: 'relay_timeout' } });
    const late = await phone.next('call');
    phone.send({ type: 'result', id: late.id, ok: true, text: 'late' });
    phone.send({ type: 'result', id: 'c_unknown', ok: true, text: 'unknown' });
    phone.answer(() => ({ ok: true, text: 'fresh' }));
    expect(await hub.call('read_page', {}, 5_000)).toEqual({ ok: true, text: 'fresh' });
  });

  it('ignores malformed JSON and unknown frame types', async () => {
    const { hub, url } = await hubWith();
    const phone = await connectPhone(url);
    phone.send('{not json');
    phone.send('[1, 2, 3]');
    phone.send({ type: 'mystery', id: 'x' });
    phone.send({ type: 'result', ok: true });
    phone.answer(() => ({ ok: true, text: 'still fine' }));
    expect(await hub.call('reload', {}, 35_000)).toEqual({ ok: true, text: 'still fine' });
    expect(phone.ws.readyState).toBe(WebSocket.OPEN);
  });

  it('sends cancel when the caller aborts', async () => {
    const { hub, url } = await hubWith();
    const phone = await connectPhone(url);
    const controller = new AbortController();
    const pending = hub.call('wait_for', { timeoutS: 10 }, 15_000, controller.signal);
    const call = await phone.next('call');
    controller.abort();
    expect(await pending).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect(await phone.next('cancel')).toEqual({ type: 'cancel', id: call.id });
  });
});

describe('DeviceHub connection changes', () => {
  it('replaces the old phone with 4001 and fails its in-flight call', async () => {
    const { hub, url } = await hubWith();
    const first = await connectPhone(url);
    await eventually(() => hub.snapshot().online);
    const pending = hub.call('navigate', { url: 'https://example.com' }, 35_000);
    await first.next('call');
    const second = await connectPhone(url, { device: { ...TEST_DEVICE, name: 'Second phone' } });
    second.answer(() => ({ ok: true, text: 'from the second phone' }));
    expect((await first.closed).code).toBe(4001);
    expect(await pending).toMatchObject({ ok: false, error: { code: 'phone_disconnected' } });
    expect(await hub.call('list_tabs', {}, 10_000)).toEqual({ ok: true, text: 'from the second phone' });
    expect(hub.snapshot().device?.name).toBe('Second phone');
  });

  it('fails an in-flight call with phone_disconnected when the phone drops', async () => {
    const { hub, url } = await hubWith();
    const phone = await connectPhone(url);
    const pending = hub.call('click', { ref: 'e3' }, 20_000);
    await phone.next('call');
    phone.ws.terminate();
    expect(await pending).toMatchObject({ ok: false, error: { code: 'phone_disconnected' } });
    await eventually(() => !hub.snapshot().online);
    expect(hub.snapshot()).toMatchObject({ online: false, device: { name: 'Test phone' } });
    expect(hub.snapshot().lastSeen).toBeTypeOf('number');
  });

  it('waits for a phone that connects within the reconnect window', async () => {
    const { hub, url } = await hubWith({ reconnectWaitMs: 3_000 });
    const pending = hub.call('screenshot', {}, 20_000);
    await sleep(100);
    const phone = await connectPhone(url);
    phone.answer(() => ({ ok: true, text: 'late but fine' }));
    expect(await pending).toEqual({ ok: true, text: 'late but fine' });
  });

  it('fails with phone_offline when no phone connects in time', async () => {
    const { hub } = await hubWith({ reconnectWaitMs: 100 });
    const started = Date.now();
    const result = await hub.call('navigate', { url: 'example.com' }, 35_000);
    expect(result).toMatchObject({ ok: false, error: { code: 'phone_offline' } });
    expect(Date.now() - started).toBeGreaterThanOrEqual(90);
  });

  it('terminates a phone that stops answering pings', async () => {
    const { hub, url } = await hubWith({ pingIntervalMs: 40 });
    const phone = await connectPhone(url, { autoPong: false });
    await eventually(() => hub.snapshot().online);
    expect((await phone.closed).code).toBe(1006);
    await eventually(() => !hub.snapshot().online);
  });

  it('closes phones with 1001 on shutdown and fails pending calls', async () => {
    const { hub, url } = await hubWith();
    const phone = await connectPhone(url);
    const pending = hub.call('reload', {}, 35_000);
    await phone.next('call');
    await hub.close();
    expect((await phone.closed).code).toBe(1001);
    expect(await pending).toMatchObject({ ok: false, error: { code: 'phone_disconnected' } });
  });
});
