import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {openLedger} from '../ledger/store.js';
import {workshopServer} from '../ledger/http.js';

export function state(t, filename = ':memory:') {
  let tick = 0;
  const ledger = openLedger(filename, () => {
    if (ledger.clock) return ledger.clock();
    return new Date(Date.UTC(2026, 11, 11, 9, 0, tick++));
  });
  t.after(() => ledger.close());
  let counter = 0;
  return {
    ledger,
    read: ledger.read,
    next(action, values = {}) {
      return ledger.perform(action, 'request_' + counter++, {revision: ledger.read().revision, ...values});
    },
  };
}

export const proposal = {title: '传感器外壳', team: '合成甲组', pieces: 2, method: 'milling'};
export const backing = {stationId: 'M-01', lotId: 'B-21'};

export function reserved(context, options = {}, allocation = {}) {
  const {orderId} = context.next('create', {...proposal, ...options});
  context.next('plan', {orderId, ...backing, ...allocation});
  return orderId;
}

export function checking(context) {
  const orderId = reserved(context);
  context.next('start', {orderId, operator: '加工岗位'});
  context.next('conclude', {orderId, outcome: 'made'});
  return orderId;
}

export function approved(context) {
  const orderId = checking(context);
  context.next('inspect', {orderId, inspector: '检验岗位', criteria: {尺寸: true, 边缘: true}});
  return orderId;
}

export async function temporary(t) {
  const directory = await mkdtemp(join(tmpdir(), 'prototype-tests-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  return directory;
}

export async function serve(t) {
  const directory = await temporary(t);
  await mkdir(join(directory, 'chunks'));
  await writeFile(join(directory, 'index.html'), '<title>测试页面</title>');
  await writeFile(join(directory, 'chunks', 'test-xyz.js'), 'export const name = "asset";');
  const context = state(t);
  const server = workshopServer(context.ledger, directory);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = 'http://127.0.0.1:' + server.address().port;
  t.after(async () => {
    const close = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await close;
  });
  return {
    ...context,
    get(path, options) {
      return fetch(host + path, options);
    },
    post(action, values, id = 'request_http', revision = context.read().revision) {
      return fetch(host + '/api/actions/' + action, {
        method: 'POST',
        headers: {'content-type': 'application/json', 'x-operation-id': id},
        body: JSON.stringify({revision, ...values}),
      });
    },
  };
}
