import assert from 'node:assert/strict';
import test from 'node:test';
import {join} from 'node:path';
import {openLedger} from '../ledger/store.js';
import {amounts} from '../workshop/inventory.js';
import {detail, trace} from '../ledger/views.js';
import {backing, checking, proposal, reserved, state, temporary} from './support.js';

test('落盘后原操作可跨连接恢复，旧版从同一数据库独立读取', async t => {
  const directory = await temporary(t);
  const file = join(directory, 'floor.sqlite');
  const clock = () => new Date('2026-12-11T01:00:00Z');
  const first = openLedger(file, clock);
  const order = first.perform('create', 'submit_010', {revision: 0, ...proposal});
  const envelope = {revision: 1, orderId: order.orderId, ...backing};
  const original = first.perform('plan', 'prepare_01', envelope);
  assert.equal(original.replayed, false);
  first.close();
  const resumed = openLedger(file, () => new Date('2026-12-11T09:40:00Z'));
  t.after(() => resumed.close());
  const reordered = {
    lotId: 'B-21', stationId: 'M-01', orderId: order.orderId, revision: 1,
  };
  const replayed = resumed.perform('plan', 'prepare_01', reordered);
  assert.deepEqual(replayed, {...original, replayed: true});
  assert.equal(replayed.at, '2026-12-11T01:00:00.000Z');
  assert.equal(resumed.read(0).revision, 0);
  assert.deepEqual(resumed.read(0).orders, {});
  assert.equal(detail(resumed.read(1), order.orderId).phase, 'draft');
  assert.equal(detail(resumed.read(), order.orderId).phase, 'reserved');
  assert.equal(resumed.read().revision, 2);
  assert.equal(amounts(resumed.read().lots['B-21']).reserved, 4);
});

test('共享快照的两个连接提交时只接受一份，再读取后检查实际短缺', async t => {
  const file = join(await temporary(t), 'race.sqlite');
  const left = state(t, file);
  const right = state(t, file);
  const first = left.next('create', {...proposal, pieces: 4}).orderId;
  const second = left.next('create', {...proposal, title: '二号外壳', pieces: 4}).orderId;
  const common = right.read().revision;
  const choice = {stationId: 'M-01', lotId: 'B-22', revision: common};
  left.ledger.perform('plan', 'lot_pick_a', {...choice, orderId: first});
  assert.throws(() => right.ledger.perform('plan', 'lot_pick_b', {...choice, orderId: second}), {
    code: 'stale_revision',
    details: {revision: common + 1},
  });
  assert.throws(() => right.ledger.perform('plan', 'lot_pick_b', {
    ...choice, orderId: second, revision: common + 1,
  }), {code: 'stock_short'});
  const current = left.read();
  assert.equal(current.revision, common + 1);
  assert.deepEqual(current.lots['B-22'].reserved, {[first + '/1']: 8});
  assert.equal(current.orders[second].phase, 'draft');
  assert.equal(right.read(common).lots['B-22'].consumed, 0);
  assert.deepEqual(right.read(common).lots['B-22'].reserved, {});
});

test('重复提交与同编号不同内容的冲突顺序优先于版次检查', t => {
  const app = state(t);
  const orderId = reserved(app);
  const start = {revision: 2, orderId, operator: '同岗甲'};
  const result = app.ledger.perform('start', 'startup_01', start);
  app.next('conclude', {orderId, outcome: 'made'});
  assert.deepEqual(app.ledger.perform('start', 'startup_01', start), {...result, replayed: true});
  assert.throws(() => app.ledger.perform('start', 'startup_01', {...start, operator: '换为另一人'}), {
    code: 'operation_conflict',
  });
  assert.throws(() => app.ledger.perform('start', 'startup_02', start), {code: 'stale_revision'});
  assert.equal(app.read().revision, 4);
  assert.equal(app.read().orders[orderId].attempts[0].operator, '同岗甲');
  assert.equal(app.read().lots['B-21'].consumed, 4);
  assert.equal(trace(app.read(), orderId).events.filter(event => event.kind === 'started').length, 1);
});

test('以等价但键序不同的终检记录重试仍可读取原回执', t => {
  const app = state(t);
  const orderId = checking(app);
  const raw = {orderId, revision: 4, criteria: {尺寸: true, 边缘: true}, inspector: '合成检验'};
  const original = app.ledger.perform('inspect', 'inspect_11', raw);
  const replay = app.ledger.perform('inspect', 'inspect_11', {...raw, criteria: {边缘: true, 尺寸: true}});
  assert.equal(replay.replayed, true);
  assert.equal(replay.revision, original.revision);
  assert.equal(app.read().revision, 5);
  assert.deepEqual(trace(app.read(), orderId).attempts[0].inspection.checks, [
    {label: '尺寸', passed: true}, {label: '边缘', passed: true},
  ]);
});

test('拒绝不会存为成功回执，并且可以在重新办理时使用新的有效请求', t => {
  const app = state(t);
  const orderId = reserved(app);
  const invalid = {revision: 2, orderId, operator: ''};
  assert.throws(() => app.ledger.perform('start', 'test_op_1', invalid), {code: 'invalid_input'});
  assert.equal(app.read().revision, 2);
  assert.throws(() => app.read(3), {code: 'unknown_revision'});
  assert.equal(app.read().stations['M-01'].active, null);
  const valid = {...invalid, operator: '加工岗位'};
  const receipt = app.ledger.perform('start', 'test_op_1', valid);
  assert.equal(receipt.replayed, false);
  assert.equal(receipt.revision, 3);
  assert.equal(app.read().stations['M-01'].active, orderId + '/1');
  assert.equal(app.read(2).stations['M-01'].active, null);
});

test('损坏的请求编号、版本和操作都不写入日志', t => {
  const app = state(t);
  assert.throws(() => app.ledger.perform('create', '__', {revision: 0, ...proposal}), {code: 'invalid_operation'});
  assert.throws(() => app.ledger.perform('create', 'valid_id_1', null), {code: 'invalid_input'});
  assert.throws(() => app.ledger.perform('create', 'valid_id_1', {revision: -1, ...proposal}), {code: 'invalid_input'});
  assert.throws(() => app.ledger.perform('create', 'valid_id_1', {revision: '0', ...proposal}), {code: 'invalid_input'});
  assert.throws(() => app.ledger.perform('unknown', 'valid_id_1', {revision: 0}), {code: 'unknown_action'});
  assert.deepEqual(app.read().orders, {});
  assert.equal(app.read().revision, 0);
  assert.throws(() => app.read(1), {code: 'unknown_revision'});
});
