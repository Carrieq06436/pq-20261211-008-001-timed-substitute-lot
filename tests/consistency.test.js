import assert from 'node:assert/strict';
import test from 'node:test';
import {checkFloor} from '../ledger/consistency.js';
import {approved, reserved, state} from './support.js';

test('发布台账前反查实物预留与试次、工位与活动试次的一一对应', t => {
  const app = state(t);
  const orderId = reserved(app);
  const snapshot = app.read();
  assert.doesNotThrow(() => checkFloor(snapshot));
  const lot = snapshot.lots['B-21'];
  lot.reserved[orderId + '/1'] -= 1;
  assert.throws(() => checkFloor(snapshot), /预留数量/u);
  lot.reserved[orderId + '/1'] += 1;
  lot.reserved.unowned = 1;
  assert.throws(() => checkFloor(snapshot), /预留条目/u);
  app.next('start', {orderId, operator: '现场操作岗'});
  const running = app.read();
  assert.doesNotThrow(() => checkFloor(running));
  running.stations['M-01'].active = null;
  assert.throws(() => checkFloor(running), /占用不一致/u);
  running.stations['M-01'].active = orderId + '/1';
  running.lots['B-21'].consumed = 5;
  assert.throws(() => checkFloor(running), /实际耗用/u);
});

test('交接记录需要独立有效的终检与一致件数', t => {
  const app = state(t);
  const orderId = approved(app);
  const accepted = app.read();
  assert.doesNotThrow(() => checkFloor(accepted));
  const attempt = accepted.orders[orderId].attempts[0];
  attempt.inspection.passed = false;
  assert.throws(() => checkFloor(accepted), /缺合格终检/u);
  attempt.inspection.passed = true;
  attempt.handoff = {pieces: 2, receipt: 'A-2'};
  assert.throws(() => checkFloor(accepted), /提前交接/u);
  app.next('handoff', {orderId, recipient: '样机保管', location: '收件区', receipt: 'A-2'});
  const delivered = app.read();
  assert.doesNotThrow(() => checkFloor(delivered));
  delivered.orders[orderId].attempts[0].handoff.pieces = 3;
  assert.throws(() => checkFloor(delivered), /签收冲突/u);
});
