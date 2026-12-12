import assert from 'node:assert/strict';
import test from 'node:test';
import {amounts} from '../workshop/inventory.js';
import {board, detail, stock, trace, transfers} from '../ledger/views.js';
import {approved, backing, checking, proposal, reserved, state} from './support.js';

test('备料占用与开工实际扣料分别影响工位、材料、证据，暂停期间允许办结', t => {
  const app = state(t);
  const orderId = reserved(app);
  const afterPlan = app.read();
  assert.equal(afterPlan.stations['M-01'].active, null);
  assert.deepEqual(amounts(afterPlan.lots['B-21']), {received: 18, consumed: 0, reserved: 4, available: 14});
  assert.equal(detail(afterPlan, orderId).phase, 'reserved');
  assert.deepEqual(detail(afterPlan, orderId).actions, ['plan', 'start', 'approve', 'cancel']);
  app.next('start', {orderId, operator: '加工台甲'});
  const running = app.read();
  assert.equal(running.stations['M-01'].active, orderId + '/1');
  assert.equal(board(running).counts.running, 1);
  assert.deepEqual(amounts(running.lots['B-21']), {received: 18, consumed: 4, reserved: 0, available: 14});
  app.next('station', {stationId: 'M-01', enabled: false, reason: '更换夹具'});
  assert.equal(board(app.read()).stations[0].enabled, false);
  assert.equal(board(app.read()).stations[0].active, orderId + '/1');
  app.next('conclude', {orderId, outcome: 'made', note: '当班已完成'});
  const current = app.read();
  assert.equal(current.stations['M-01'].active, null);
  assert.equal(current.stations['M-01'].enabled, false);
  assert.equal(detail(current, orderId).phase, 'checking');
  assert.deepEqual(transfers(current).items, []);
  const history = trace(current, orderId);
  assert.deepEqual(history.events.map(item => item.kind), ['submitted', 'reserved', 'started', 'made']);
  assert.deepEqual(history.stationEvents.map(item => item.kind), ['started', 'paused', 'released']);
  assert.equal(history.consumption, 4);
  assert.equal(app.read(afterPlan.revision).lots['B-21'].consumed, 0);
});

test('同一工位允许多单备料，真正开工只有一个，拒绝不破坏其他预留', t => {
  const app = state(t);
  const first = reserved(app);
  const second = reserved(app, {title: '电源样机'});
  app.next('start', {orderId: first, operator: '当班甲'});
  const active = app.read();
  assert.deepEqual(detail(active, second).start, {ok: false, code: 'station_busy', reason: '工位正在试制其他工单'});
  assert.throws(() => app.next('start', {orderId: second, operator: '当班乙'}), {code: 'station_busy'});
  assert.deepEqual(app.read(), active);
  assert.deepEqual(stock(active).lots[0].reservations, [{attempt: second + '/1', quantity: 4}]);
  app.next('conclude', {orderId: first, outcome: 'failed', note: '走刀有毛边'});
  assert.equal(detail(app.read(), second).start.ok, true);
  app.next('start', {orderId: second, operator: '当班乙'});
  const resumed = app.read();
  assert.equal(resumed.stations['M-01'].active, second + '/1');
  assert.deepEqual(stock(resumed).lots[0].reservations, []);
  assert.equal(stock(resumed).lots[0].consumed, 8);
  assert.equal(detail(resumed, first).phase, 'failed');
});

test('暂停工位保留已备料承诺，恢复后才能扣料', t => {
  const app = state(t);
  const orderId = reserved(app);
  app.next('station', {stationId: 'M-01', enabled: false, reason: '临检'});
  const paused = app.read();
  assert.equal(detail(paused, orderId).start.code, 'station_closed');
  assert.throws(() => app.next('start', {orderId, operator: '当班甲'}), {code: 'station_closed'});
  assert.throws(() => app.next('station', {stationId: 'M-01', enabled: false, reason: '再暂停'}), {code: 'unchanged'});
  assert.deepEqual(app.read(), paused);
  assert.equal(paused.lots['B-21'].reserved[orderId + '/1'], 4);
  assert.equal(paused.lots['B-21'].consumed, 0);
  app.next('station', {stationId: 'M-01', enabled: true, reason: '临检完成'});
  assert.deepEqual(detail(app.read(), orderId).start, {ok: true});
  app.next('start', {orderId, operator: '当班甲'});
  assert.equal(app.read().lots['B-21'].consumed, 4);
});

test('撤回应释放本次预留，失败试次之前实际耗用不能退回', t => {
  const app = state(t);
  const orderId = reserved(app);
  app.next('start', {orderId, operator: '当班甲'});
  app.next('conclude', {orderId, outcome: 'failed', note: '定位漂移'});
  app.next('plan', {orderId, stationId: 'M-02', lotId: 'B-22'});
  const staged = app.read();
  assert.equal(stock(staged).lots[1].reserved, 4);
  app.next('cancel', {orderId, reason: '样机方案调整'});
  const canceled = app.read();
  assert.equal(stock(canceled).lots[1].reserved, 0);
  assert.equal(stock(canceled).lots[1].available, 8);
  assert.equal(stock(canceled).lots[0].consumed, 4);
  assert.deepEqual(detail(canceled, orderId).actions, []);
  const report = trace(canceled, orderId);
  assert.deepEqual(report.attempts.map(item => item.material.status), ['consumed', 'released']);
  assert.equal(report.events.at(-1).reason, '样机方案调整');
  assert.throws(() => app.next('plan', {orderId, ...backing}), {code: 'phase_conflict'});
});

test('工艺、工位上限、材料类型和短缺均以同一工单件数判断', t => {
  const app = state(t);
  const orderId = app.next('create', {...proposal, pieces: 5}).orderId;
  const before = app.read();
  const work = detail(before, orderId);
  assert.equal(work.stationOptions.find(item => item.id === 'M-01').code, 'station_capacity');
  assert.equal(work.stationOptions.find(item => item.id === 'P-01').code, 'wrong_station');
  assert.equal(work.lotOptions.find(item => item.id === 'B-22').quantity, 10);
  assert.equal(work.lotOptions.find(item => item.id === 'B-22').ok, false);
  assert.throws(() => app.next('plan', {orderId, stationId: 'M-01', lotId: 'B-21'}), {code: 'station_capacity'});
  assert.throws(() => app.next('plan', {orderId, stationId: 'P-01', lotId: 'B-21'}), {code: 'wrong_station'});
  assert.throws(() => app.next('plan', {orderId, stationId: 'M-02', lotId: 'F-08'}), {code: 'material_mismatch'});
  assert.throws(() => app.next('plan', {orderId, stationId: 'M-02', lotId: 'B-22'}), {
    code: 'stock_short', details: {available: 8},
  });
  assert.deepEqual(app.read(), before);
  app.next('plan', {orderId, stationId: 'M-02', lotId: 'B-21'});
  assert.equal(stock(app.read()).lots[0].reserved, 10);
});

test('实际终检退回后第二次使用新料，交接只接受本次通过的样机', t => {
  const app = state(t);
  const orderId = checking(app);
  const handoff = {orderId, recipient: '倪老师', location: '标本陈列柜', receipt: 'A-1'};
  assert.throws(() => app.next('handoff', handoff), {code: 'phase_conflict'});
  assert.throws(() => app.next('inspect', {orderId, inspector: '周老师', criteria: {尺寸: false}}), {code: 'invalid_input'});
  assert.throws(() => app.next('inspect', {orderId, inspector: '周老师', criteria: {尺寸: false, 边缘: true}}), {code: 'invalid_input'});
  app.next('inspect', {
    orderId, inspector: '周老师', criteria: {尺寸: false, 边缘: true}, note: '与合成基准不符',
  });
  const failed = app.read();
  assert.equal(detail(failed, orderId).phase, 'failed');
  assert.equal(failed.orders[orderId].attempts[0].inspection.passed, false);
  assert.equal(failed.stations['M-01'].active, null);
  assert.deepEqual(transfers(failed).items, []);
  assert.throws(() => app.next('handoff', handoff), {code: 'phase_conflict'});
  app.next('plan', {orderId, stationId: 'M-02', lotId: 'B-22'});
  app.next('start', {orderId, operator: '第二班'});
  app.next('conclude', {orderId, outcome: 'made'});
  app.next('inspect', {orderId, inspector: '周老师', criteria: {尺寸: true, 边缘: true}});
  assert.equal(transfers(app.read()).items[0].attemptId, orderId + '/2');
  app.next('handoff', handoff);
  const complete = app.read();
  assert.equal(complete.orders[orderId].attempts[0].handoff, undefined);
  assert.equal(complete.orders[orderId].attempts[1].handoff.receipt, 'A-1');
  assert.equal(trace(complete, orderId).consumption, 8);
  assert.equal(board(complete).counts.delivered, 1);
  assert.equal(transfers(complete).items[0].handoff.pieces, 2);
});

test('不同工艺用不同的料件和判定项，签收编号不可跨单重复', t => {
  const app = state(t);
  const earlier = approved(app);
  app.next('handoff', {orderId: earlier, recipient: '黎老师', location: '展品仓', receipt: 'ZX-3'});
  const later = reserved(app, {method: 'printing', title: '连接支架'}, {stationId: 'P-01', lotId: 'F-08'});
  app.next('start', {orderId: later, operator: '专用岗'});
  app.next('conclude', {orderId: later, outcome: 'made'});
  assert.equal(stock(app.read()).lots[2].consumed, 6);
  assert.deepEqual(detail(app.read(), later).checks, ['孔距', '承托']);
  assert.throws(() => app.next('inspect', {
    orderId: later, inspector: '检验甲', criteria: {尺寸: true, 边缘: true},
  }), {code: 'invalid_input'});
  app.next('inspect', {orderId: later, inspector: '检验甲', criteria: {孔距: true, 承托: true}});
  const before = app.read();
  assert.throws(() => app.next('handoff', {
    orderId: later, recipient: '胡老师', location: '展品仓', receipt: ' ZX-3 ',
  }), {code: 'receipt_used'});
  assert.deepEqual(app.read(), before);
  assert.equal(detail(before, later).phase, 'accepted');
  assert.equal(transfers(before).items.filter(item => item.handoff).length, 1);
});

test('边界输入不会创建无效任务或改变正在办理的状态', t => {
  const app = state(t);
  for (const bad of [
    {pieces: 0}, {pieces: 9}, {pieces: '2'}, {pieces: 1.5},
    {title: '   '}, {title: 'x'.repeat(61)}, {team: '乙\n甲'}, {method: 'constructor'},
  ]) {
    assert.throws(() => app.next('create', {...proposal, ...bad}));
    assert.equal(app.read().revision, 0);
    assert.equal(app.read().nextOrder, 1);
  }
  const orderId = reserved(app);
  assert.throws(() => app.next('start', {orderId, operator: ' '}), {code: 'invalid_input'});
  assert.equal(app.read().stations['M-01'].active, null);
  app.next('start', {orderId, operator: '当值'});
  assert.throws(() => app.next('cancel', {orderId, reason: '申请撤回'}), {code: 'phase_conflict'});
  assert.throws(() => app.next('conclude', {orderId, outcome: 'failed'}), {code: 'invalid_input'});
  assert.throws(() => app.next('conclude', {orderId, outcome: 'unknown'}), {code: 'invalid_input'});
  assert.equal(app.read().stations['M-01'].active, orderId + '/1');
  assert.equal(app.read().orders[orderId].phase, 'running');
});
