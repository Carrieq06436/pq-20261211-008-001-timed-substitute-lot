import assert from 'node:assert/strict';
import test from 'node:test';
import {board, detail, stock, trace, traceCsv} from '../ledger/views.js';
import {backing, proposal, state} from './support.js';

const expiry = '2026-12-11T10:00:00Z';

function approval(overrides = {}) {
  return {
    approver: '材料管理岗',
    lotId: 'B-22',
    unitsPerPiece: 3,
    stationIds: ['M-02'],
    expiresAt: expiry,
    ...overrides,
  };
}

function approve(context, orderId, overrides = {}) {
  return context.next('approve', {orderId, ...approval(overrides)}).approvalId;
}

test('代料核准登记替代批、单件定额、兼容工位与到期时间', t => {
  const app = state(t);
  const {orderId} = app.next('create', proposal);
  assert.throws(() => app.next('approve', {orderId, ...approval({expiresAt: '2026-12-11T08:00:00Z'})}),
    {code: 'invalid_expiry'});
  assert.throws(() => app.next('approve', {orderId, ...approval({stationIds: []})}), {code: 'invalid_input'});
  assert.throws(() => app.next('approve', {orderId, ...approval({stationIds: ['P-01']})}),
    {code: 'wrong_station'});
  assert.throws(() => app.next('approve', {orderId, ...approval({unitsPerPiece: 0})}), {code: 'invalid_input'});
  const id = approve(app, orderId);
  const view = detail(app.read(), orderId);
  assert.equal(id, 'S-001-C1');
  assert.equal(view.approvals.length, 1);
  assert.deepEqual(view.approvals[0].stationIds, ['M-02']);
  assert.equal(view.approvals[0].expired, false);
  assert.ok(view.actions.includes('approve'));
  assert.equal(trace(app.read(), orderId).events.at(-1).kind, 'substitute_approved');
});

test('按代料核准备料使用替代批与替代定额，标准料路仍可用', t => {
  const app = state(t);
  const {orderId} = app.next('create', proposal);
  const approvalId = approve(app, orderId);
  app.next('plan', {orderId, stationId: 'M-02', approvalId});
  const planned = app.read();
  const attempt = planned.orders[orderId].attempts[0];
  assert.equal(attempt.material.lotId, 'B-22');
  assert.equal(attempt.material.unitsPerPiece, 3);
  assert.equal(attempt.material.quantity, 6);
  assert.equal(attempt.material.approvalId, approvalId);
  assert.deepEqual(stock(planned).lots[1].reservations, [{attempt: orderId + '/1', quantity: 6}]);
  assert.doesNotThrow(() => app.next('start', {orderId, operator: '多用台岗'}));
  assert.equal(app.read().lots['B-22'].consumed, 6);
});

test('代料备料拒绝越界工位、过期核准与不足余量，并且不动既有预留和工位安排', t => {
  const app = state(t);
  const {orderId} = app.next('create', proposal);
  const approvalId = approve(app, orderId);
  app.next('plan', {orderId, stationId: 'M-01', lotId: 'B-21'});
  const settled = app.read();
  const before = structuredClone(settled.orders[orderId].attempts[0]);
  assert.throws(() => app.next('plan', {orderId, stationId: 'M-01', approvalId}), {code: 'approval_station'});
  assert.throws(() => app.next('plan', {orderId, stationId: 'M-02', approvalId: 'S-001-C9'}),
    {code: 'not_found'});
  assert.deepEqual(app.read(), settled);
  assert.deepEqual(app.read().orders[orderId].attempts[0], before);
  assert.equal(app.read().lots['B-21'].reserved[orderId + '/1'], 4);

  app.next('approve', {orderId, ...approval({lotId: 'B-22', unitsPerPiece: 8, stationIds: ['M-02']})});
  assert.throws(() => app.next('plan', {orderId, stationId: 'M-02', approvalId: 'S-001-C2'}),
    {code: 'stock_short', details: {available: 8}});
  assert.deepEqual(app.read().orders[orderId].attempts[0], before);
  assert.equal(app.read().lots['B-21'].reserved[orderId + '/1'], 4);
  assert.deepEqual(app.read().lots['B-22'].reserved, {});
});

test('代料预留跨过到期仍未开工即释放额度，原单退回待备料并可重新办理', t => {
  const app = state(t);
  const {orderId} = app.next('create', proposal);
  const approvalId = approve(app, orderId);
  app.next('plan', {orderId, stationId: 'M-02', approvalId});
  app.ledger.clock = () => new Date('2026-12-11T10:00:30Z');
  const stalled = app.read();
  assert.equal(stalled.orders[orderId].phase, 'reserved');
  const other = app.next('create', {...proposal, title: '另一批外壳'}).orderId;
  const released = app.read();
  assert.equal(released.orders[orderId].phase, 'draft');
  assert.equal(released.orders[orderId].attempts[0].status, 'expired');
  assert.equal(released.lots['B-22'].reserved[orderId + '/1'], undefined);
  assert.equal(stock(released).lots[1].available, 8);
  assert.equal(trace(released, orderId).events.at(-1).kind, 'approval_expired');
  app.next('plan', {orderId: other, stationId: 'M-02', lotId: 'B-22'});
  assert.equal(stock(app.read()).lots[1].reserved, 4);
  app.next('plan', {orderId, stationId: 'M-01', lotId: 'B-21'});
  const replanned = app.read();
  assert.equal(replanned.orders[orderId].phase, 'reserved');
  assert.equal(replanned.orders[orderId].attempts.length, 2);
  assert.equal(replanned.lots['B-21'].reserved[orderId + '/2'], 4);
});

test('旧页面跨过到期点击开始被拦截：不扣料、不占工位，另一单可正常备料', t => {
  const app = state(t);
  const {orderId} = app.next('create', proposal);
  const approvalId = approve(app, orderId);
  app.next('plan', {orderId, stationId: 'M-02', approvalId});
  const other = app.next('create', {...proposal, title: '晚班外壳'}).orderId;
  const staleRevision = app.read().revision;
  app.ledger.clock = () => new Date('2026-12-11T10:05:00Z');
  const result = app.ledger.perform('start', 'late_start_1', {revision: staleRevision, orderId, operator: '晚班'});
  const after = app.read();
  assert.equal(result.expired, true);
  assert.equal(after.stations['M-02'].active, null);
  assert.equal(after.lots['B-22'].reserved[orderId + '/1'], undefined);
  assert.equal(after.lots['B-22'].consumed, 0);
  assert.equal(after.orders[orderId].phase, 'draft');
  app.next('plan', {orderId: other, stationId: 'M-02', lotId: 'B-22'});
  assert.equal(stock(app.read()).lots[1].reserved, 4);
});

test('到期前已开工扣料的试次跨过到期仍能办结终检交接', t => {
  const app = state(t);
  const {orderId} = app.next('create', proposal);
  const approvalId = approve(app, orderId);
  app.next('plan', {orderId, stationId: 'M-02', approvalId});
  app.ledger.clock = () => new Date('2026-12-11T09:59:00Z');
  app.next('start', {orderId, operator: '多用台岗'});
  app.ledger.clock = () => new Date('2026-12-11T11:00:00Z');
  app.next('conclude', {orderId, outcome: 'made', note: '按代料工艺完成'});
  app.next('inspect', {orderId, inspector: '终检岗', criteria: {尺寸: true, 边缘: true}});
  app.next('handoff', {orderId, recipient: '样机保管', location: '收件区', receipt: 'X-9'});
  const done = app.read();
  assert.equal(done.orders[orderId].phase, 'delivered');
  assert.equal(done.lots['B-22'].consumed, 6);
  assert.equal(trace(done, orderId).consumption, 6);
});

test('追溯与 CSV 回放对应版次的替代批号、定额与预留状态', t => {
  const app = state(t);
  const {orderId} = app.next('create', proposal);
  const approvalId = approve(app, orderId);
  app.next('plan', {orderId, stationId: 'M-02', approvalId});
  const reservedRevision = app.read().revision;
  app.next('start', {orderId, operator: '多用台岗'});
  const runningRevision = app.read().revision;
  const reserved = trace(app.read(reservedRevision), orderId);
  assert.equal(reserved.attempts[0].material.lotId, 'B-22');
  assert.equal(reserved.attempts[0].material.unitsPerPiece, 3);
  assert.equal(reserved.attempts[0].material.status, 'held');
  assert.equal(reserved.attempts[0].material.approvalId, approvalId);
  const csv = traceCsv(reserved);
  assert.match(csv, /"B-22","6","held","reserved"/u);
  assert.match(csv, /"3","S-001-C1"\r\n?$/u);
  assert.equal(trace(app.read(runningRevision), orderId).attempts[0].material.status, 'consumed');
  assert.equal(trace(app.read(), orderId).consumption, 6);
});

test('同操作编号重试登记与代料备料保持幂等', t => {
  const app = state(t);
  const {orderId} = app.next('create', proposal);
  const first = app.ledger.perform('approve', 'approve_retry', {revision: 1, orderId, ...approval()});
  const replay = app.ledger.perform('approve', 'approve_retry', {revision: 1, orderId, ...approval()});
  assert.deepEqual(replay, {...first, replayed: true});
  const plan = app.ledger.perform('plan', 'plan_retry', {
    revision: 2, orderId, stationId: 'M-02', approvalId: first.approvalId,
  });
  const again = app.ledger.perform('plan', 'plan_retry', {
    revision: 2, approvalId: first.approvalId, stationId: 'M-02', orderId,
  });
  assert.deepEqual(again, {...plan, replayed: true});
  assert.deepEqual(stock(app.read()).lots[1].reservations, [{attempt: orderId + '/1', quantity: 6}]);
  assert.equal(board(app.read()).revision, 3);
});
