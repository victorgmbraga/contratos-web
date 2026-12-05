import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { PncpClient } from '../src/pncp-core.js';
import { operation } from '../src/operation.js';
import { config } from './helpers.js';

test('RATE-04: retentativas HTTP liberam a vaga durante a espera e preservam a pausa global de 429', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  for (const status of [502, 503, 504, 429]) {
    const start = Date.now(),
      starts = [],
      cfg = config({ PNCP_MAX_CONCURRENT_REQUESTS: 1, PNCP_MAX_RETRIES: 1 });
    let attempts = 0;
    const client = new PncpClient(cfg, {
      fetcher: async url => {
        starts.push({ url, at: Date.now() });
        return url.endsWith('/background') && attempts++ === 0
          ? new Response(null, { status, headers: { 'Retry-After': '5' } })
          : Response.json({ ok: true });
      }
    });
    const background = operation(cfg, undefined, undefined, 'background'),
      foreground = operation(cfg);
    try {
      const back = client.get('https://pncp.gov.br/background', background);
      await settle();
      assert.equal(client.active, 0, 'A espera HTTP não ocupa uma vaga');
      const front = client.get('https://pncp.gov.br/foreground', foreground);
      await settle();
      t.mock.timers.tick(1);
      await settle();
      assert.equal(starts.length, status === 429 ? 1 : 2);
      if (status !== 429) {
        assert.equal(starts[1].at, start + 1);
        await front;
      }
      t.mock.timers.tick(4999);
      await settle();
      t.mock.timers.tick(1);
      await settle();
      await Promise.all([back, front]);
      assert.equal(client.active, 0);
      assert.equal(client.queue.length, 0);
      if (status === 429) assert(starts.slice(1).every(call => call.at >= start + 5000));
    } finally {
      background.finish();
      foreground.finish();
    }
  }
});

test('RATE-05: cancelar durante Retry-After encerra a espera e não executa outra tentativa', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const cfg = config({ PNCP_MAX_RETRIES: 1 }),
    controller = new AbortController(),
    op = operation(cfg, controller.signal);
  let calls = 0;
  const client = new PncpClient(cfg, {
    fetcher: async () => {
      calls++;
      return new Response(null, { status: 503, headers: { 'Retry-After': '5' } });
    }
  });
  try {
    const pending = client.get('https://pncp.gov.br/test', op),
      rejected = assert.rejects(pending, error => error.name === 'AbortError');
    await settle();
    assert.equal(client.active, 0);
    controller.abort();
    await rejected;
    t.mock.timers.tick(5000);
    await settle();
    assert.equal(calls, 1);
    assert.equal(client.queue.length, 0);
  } finally {
    op.finish();
  }
});

// A fixed clock verifies request starts without timing-sensitive wall-clock assertions.
test('RATE-01: cancelar durante a espera não adia o início das próximas chamadas', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const cfg = config({ PNCP_REQUESTS_PER_SECOND: 1 }),
    starts = [];
  const client = new PncpClient(cfg, {
    fetcher: async () => {
      starts.push(Date.now());
      return Response.json({ ok: true });
    }
  });
  const first = operation(cfg),
    cancel = new AbortController(),
    waiting = operation(cfg, cancel.signal),
    next = operation(cfg);
  try {
    const initial = client.get('https://pncp.gov.br/test', first);
    await settle();
    t.mock.timers.tick(0);
    await settle();
    await initial;
    const abandoned = client.get('https://pncp.gov.br/test', waiting),
      rejected = assert.rejects(abandoned, error => error.name === 'AbortError');
    await settle();
    cancel.abort();
    await rejected;
    const pending = client.get('https://pncp.gov.br/test', next);
    await settle();
    t.mock.timers.tick(999);
    await settle();
    assert.equal(starts.length, 1);
    t.mock.timers.tick(1);
    await settle();
    assert.deepEqual(starts, [10000, 11000]);
    await pending;
  } finally {
    cancel.abort();
    first.finish();
    waiting.finish();
    next.finish();
  }
});

test('RATE-03: operações de primeiro plano passam à frente da pré-carga em segundo plano', async () => {
  const cfg = config({ PNCP_MAX_CONCURRENT_REQUESTS: 1 }),
    client = new PncpClient(cfg, { fetcher: async () => Response.json({ ok: true }) });
  const first = operation(cfg),
    background = operation(cfg, undefined, undefined, 'background'),
    foreground = operation(cfg, undefined, undefined, 'foreground'),
    order = [];
  try {
    await client.acquire(first.signal);
    const queuedBackground = client.acquire(background.signal, 'background').then(() => order.push('background'));
    const queuedForeground = client.acquire(foreground.signal, 'foreground').then(() => order.push('foreground'));
    await settle();
    assert.deepEqual(order, []);
    client.release();
    await queuedForeground;
    assert.deepEqual(order, ['foreground']);
    client.release();
    await queuedBackground;
    assert.deepEqual(order, ['foreground', 'background']);
  } finally {
    first.finish();
    background.finish();
    foreground.finish();
  }
});

test('RATE-02: chamadas já em espera respeitam Retry-After recebido por outra operação', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const cfg = config({ PNCP_REQUESTS_PER_SECOND: 1 }),
    starts = [];
  let finishLimited;
  const client = new PncpClient(cfg, {
    fetcher: async () => {
      starts.push(Date.now());
      if (starts.length === 1)
        return new Promise(resolve => {
          finishLimited = () => resolve(new Response(null, { status: 429, headers: { 'Retry-After': '5' } }));
        });
      return Response.json({ ok: true });
    }
  });
  const first = operation(cfg),
    next = operation(cfg);
  try {
    const limited = client.get('https://pncp.gov.br/test', first),
      rejected = assert.rejects(limited, error => error.code === 'PNCP_UNAVAILABLE');
    await settle();
    t.mock.timers.tick(0);
    await settle();
    const pending = client.get('https://pncp.gov.br/test', next);
    await settle();
    finishLimited();
    await rejected;
    t.mock.timers.tick(1000);
    await settle();
    assert.equal(starts.length, 1);
    t.mock.timers.tick(4000);
    await settle();
    assert.deepEqual(starts, [10000, 15000]);
    await pending;
  } finally {
    first.finish();
    next.finish();
  }
});

test('RATE-06: primeiro plano passa à frente de pré-carga em segundo plano também na fila de ritmo', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const cfg = config({ PNCP_MAX_CONCURRENT_REQUESTS: 2, PNCP_REQUESTS_PER_SECOND: 2 }),
    starts = [];
  const client = new PncpClient(cfg, {
    fetcher: async url => {
      starts.push({ path: new URL(url).pathname, at: Date.now() });
      return Response.json({ ok: true });
    }
  });
  const bg1 = operation(cfg, undefined, undefined, 'background'),
    bg2 = operation(cfg, undefined, undefined, 'background'),
    fg = operation(cfg, undefined, undefined, 'foreground');
  try {
    const first = client.get('https://pncp.gov.br/background-1', bg1);
    const second = client.get('https://pncp.gov.br/background-2', bg2);
    const search = client.get('https://pncp.gov.br/foreground', fg);
    await settle();
    assert.deepEqual(starts, [{ path: '/background-1', at: 10000 }]);
    t.mock.timers.tick(500);
    await settle();
    assert.deepEqual(starts, [
      { path: '/background-1', at: 10000 },
      { path: '/foreground', at: 10500 }
    ]);
    t.mock.timers.tick(500);
    await settle();
    assert.deepEqual(starts, [
      { path: '/background-1', at: 10000 },
      { path: '/foreground', at: 10500 },
      { path: '/background-2', at: 11000 }
    ]);
    await Promise.all([first, second, search]);
    assert.equal(client.active, 0);
    assert.equal(client.queue.length, 0);
    assert.equal(client.slotTimer, null);
  } finally {
    bg1.finish();
    bg2.finish();
    fg.finish();
  }
});

test('RATE-07: requisição em fila não inicia depois de Retry-After definido por outra chamada em voo', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const cfg = config({ PNCP_MAX_CONCURRENT_REQUESTS: 2, PNCP_REQUESTS_PER_SECOND: 100000 }),
    events = [],
    gates = new Map();
  const client = new PncpClient(cfg, {
    fetcher: url => {
      const path = new URL(url).pathname;
      events.push({ event: 'fetch', path, at: Date.now() });
      if (path === '/req0' || path === '/req1') {
        const gate = Promise.withResolvers();
        gates.set(path, gate);
        return gate.promise;
      }
      return Promise.resolve(Response.json({ ok: true }));
    },
    logger: entry => {
      if (entry.status === 429) events.push({ event: '429', at: Date.now() });
    }
  });
  const op0 = operation(cfg),
    op1 = operation(cfg),
    op2 = operation(cfg);
  try {
    const req0 = client.get('https://pncp.gov.br/req0', op0, true);
    t.mock.timers.tick(1);
    const req1 = client.get('https://pncp.gov.br/req1', op1),
      rejected = assert.rejects(req1, error => error.code === 'PNCP_UNAVAILABLE');
    const req2 = client.get('https://pncp.gov.br/req2', op2);
    await settle();
    t.mock.timers.tick(1);
    // Mesmo resolvendo req0 (204) e o 429 de req1 no mesmo turno, req2 nunca inicia depois do 429 antes do Retry-After.
    gates.get('/req0').resolve(new Response(null, { status: 204 }));
    gates.get('/req1').resolve(new Response(null, { status: 429, headers: { 'Retry-After': '5' } }));
    await Promise.all([req0, rejected, req2]);
    const limitedIndex = events.findIndex(item => item.event === '429');
    const req2Index = events.findIndex(item => item.event === 'fetch' && item.path === '/req2');
    assert(limitedIndex >= 0 && req2Index >= 0);
    assert(req2Index < limitedIndex || events[req2Index].at >= events[limitedIndex].at + 5000);
  } finally {
    op0.finish();
    op1.finish();
    op2.finish();
  }
});

test('RATE-08: falha de orçamento que aborta irmãs na fila não sobrescreve o intervalo de outra chamada', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const cfg = config({ PNCP_MAX_CONCURRENT_REQUESTS: 2, PNCP_REQUESTS_PER_SECOND: 2 }),
    starts = [],
    shared = new AbortController();
  let budgetCalls = 0;
  const budget = {
    reserveRequest() {
      if (++budgetCalls > 0) {
        t.mock.timers.setTime(Date.now() + 500);
        shared.abort(new Error('budget'));
        throw new Error('budget');
      }
    },
    consumeBytes() {}
  };
  const client = new PncpClient(cfg, {
    fetcher: async url => {
      starts.push({ path: new URL(url).pathname, at: Date.now() });
      return Response.json({ ok: true });
    }
  });
  const first = operation(cfg),
    failA = operation(cfg, shared.signal, undefined, 'foreground', budget),
    failB = operation(cfg, shared.signal, undefined, 'foreground', budget),
    other1 = operation(cfg),
    other2 = operation(cfg);
  try {
    const p0 = client.get('https://pncp.gov.br/first', first);
    const pA = assert.rejects(client.get('https://pncp.gov.br/fail-a', failA), /budget/);
    const pB = assert.rejects(client.get('https://pncp.gov.br/fail-b', failB), /budget/);
    const p1 = client.get('https://pncp.gov.br/other-1', other1);
    const p2 = client.get('https://pncp.gov.br/other-2', other2);
    await settle();
    t.mock.timers.tick(500);
    await settle();
    assert.deepEqual(starts, [
      { path: '/first', at: 10000 },
      { path: '/other-1', at: 11000 }
    ]);
    t.mock.timers.tick(500);
    await settle();
    assert.deepEqual(starts, [
      { path: '/first', at: 10000 },
      { path: '/other-1', at: 11000 },
      { path: '/other-2', at: 11500 }
    ]);
    await Promise.all([p0, pA, pB, p1, p2]);
    assert.equal(client.active, 0);
    assert.equal(client.queue.length, 0);
    assert.equal(client.slotTimer, null);
  } finally {
    first.finish();
    failA.finish();
    failB.finish();
    other1.finish();
    other2.finish();
  }
});
