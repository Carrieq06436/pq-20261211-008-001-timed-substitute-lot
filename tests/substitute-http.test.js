import assert from 'node:assert/strict';
import test from 'node:test';
import {backing, proposal, serve} from './support.js';

const request = overrides => ({
  approver: '材料管理岗', lotId: 'B-22', unitsPerPiece: 3, stationIds: ['M-02'],
  expiresAt: '2030-01-01T00:00:00Z', ...overrides,
});

test('HTTP 登记代料核准后读取到兼容工位与替代定额', async t => {
  const app = await serve(t);
  const created = await (await app.post('create', proposal, 'sub_create_1')).json();
  const reply = await app.post('approve', {orderId: created.orderId, ...request()}, 'sub_approve_1');
  assert.equal(reply.status, 201);
  const receipt = await reply.json();
  assert.equal(receipt.approvalId, 'S-001-C1');
  const detail = await (await app.get('/api/orders/S-001')).json();
  assert.deepEqual(detail.approvals.map(item => [item.id, item.lotId, item.unitsPerPiece, item.stationIds]),
    [['S-001-C1', 'B-22', 3, ['M-02']]]);
  assert.ok(detail.substituteLots.some(lot => lot.id === 'F-08'));
  const replay = await app.post('approve', {orderId: created.orderId, ...request()}, 'sub_approve_1', 1);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).replayed, true);
});

test('代料越界工位与过期核准返回结构化错误且不改动原备料', async t => {
  const app = await serve(t);
  const created = await (await app.post('create', proposal, 'sub_create_2')).json();
  const orderId = created.orderId;
  await app.post('approve', {orderId, ...request()}, 'sub_approve_2');
  const plan = await app.post('plan', {orderId, ...backing}, 'sub_plan_1');
  assert.equal(plan.status, 201);
  const blocked = await app.post('plan', {orderId, stationId: 'M-01', approvalId: 'S-001-C1'},
    'sub_plan_2');
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).error, 'approval_station');
  const short = await app.post('approve', {
    orderId, ...request({unitsPerPiece: 12}),
  }, 'sub_approve_3');
  assert.equal(short.status, 201);
  const over = await app.post('plan', {orderId, stationId: 'M-02', approvalId: 'S-001-C2'}, 'sub_plan_3');
  assert.equal(over.status, 409);
  assert.equal((await over.json()).error, 'stock_short');
  const stock = await (await app.get('/api/stock')).json();
  assert.equal(stock.lots.find(lot => lot.id === 'B-21').reserved, 4);
  assert.equal(stock.lots.find(lot => lot.id === 'B-22').reserved, 0);
  const detail = await (await app.get('/api/orders/S-001')).json();
  assert.equal(detail.attempt.stationId, 'M-01');
  assert.equal(detail.attempt.material.lotId, 'B-21');
});

test('过期点击开始返回 409 并释放额度，重试同编号仍拿回原拦截回执', async t => {
  const app = await serve(t);
  const created = await (await app.post('create', proposal, 'sub_create_3')).json();
  const orderId = created.orderId;
  const expiresAt = '2026-12-11T09:30:00.000Z';
  await app.post('approve', {orderId, ...request({expiresAt})}, 'sub_approve_4');
  const plan = await app.post('plan', {orderId, stationId: 'M-02', approvalId: 'S-001-C1'}, 'sub_plan_4');
  assert.equal(plan.status, 201);
  assert.equal((await (await app.get('/api/stock')).json()).lots.find(lot => lot.id === 'B-22').reserved, 6);
  app.ledger.clock = () => new Date('2026-12-11T09:31:00Z');
  const stale = await app.post('start', {orderId, operator: '晚班岗'}, 'sub_start_1');
  assert.equal(stale.status, 409);
  const failure = await stale.json();
  assert.equal(failure.error, 'approval_expired');
  const stock = await (await app.get('/api/stock')).json();
  assert.equal(stock.lots.find(lot => lot.id === 'B-22').reserved, 0);
  assert.equal(stock.lots.find(lot => lot.id === 'B-22').available, 8);
  const board = await (await app.get('/api/board')).json();
  assert.equal(board.orders[0].phase, 'draft');
  assert.equal(board.stations.find(item => item.id === 'M-02').active, null);
  const again = await app.post('start', {orderId, operator: '晚班岗'}, 'sub_start_1', 3);
  assert.equal(again.status, 409);
  assert.equal((await again.json()).error, 'approval_expired');
  assert.equal((await (await app.get('/api/stock')).json()).lots.find(lot => lot.id === 'B-22').reserved, 0);
  const conflict = await app.post('start', {orderId, operator: '晚班岗'}, 'sub_start_1', board.revision);
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error, 'operation_conflict');
});
