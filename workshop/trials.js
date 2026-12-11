import {methods} from './catalog.js';
import {reserve, settle} from './inventory.js';
import {assignment, begin, finish, setStation} from './stations.js';
import {certify, dispatch} from './custody.js';
import {entry, notice, requireRule, text, whole} from './rules.js';

function create(state, input, at) {
  const title = text(input.title, '样机名称', 60);
  const team = text(input.team, '小组', 40);
  const pieces = whole(input.pieces, '样机件数', 1, 8);
  const method = entry(methods, input.method, '试制工艺');
  const id = 'S-' + String(state.nextOrder++).padStart(3, '0');
  const order = {id, title, team, pieces, method: method.id, phase: 'draft', attempts: [], history: []};
  state.orders[id] = order;
  notice(order, 'submitted', at, {team});
  return {orderId: id};
}

function allow(order, phases) {
  requireRule(phases.includes(order.phase), 'phase_conflict', '该工单状态下不能办理这项操作',
    409, {phase: order.phase});
}

function plan(state, order, input, at) {
  allow(order, ['draft', 'failed']);
  const method = methods[order.method];
  const station = assignment(state, input.stationId, method, order.pieces);
  const id = order.id + '/' + (order.attempts.length + 1);
  const material = reserve(state, id, method, input.lotId, order.pieces);
  order.attempts.push({id, stationId: station.id, material, status: 'reserved', reservedAt: at});
  order.phase = 'reserved';
  notice(order, 'reserved', at, {attemptId: id, stationId: station.id, lotId: material.lotId});
}

function start(state, order, input, at) {
  allow(order, ['reserved']);
  const current = order.attempts.at(-1);
  const station = assignment(state, current.stationId, methods[order.method], order.pieces, true);
  const operator = text(input.operator, '操作员', 40);
  settle(state, current.id, current.material, 'consumed');
  begin(station, current.id, at);
  current.operator = operator;
  current.startedAt = at;
  current.status = 'running';
  order.phase = 'running';
  notice(order, 'started', at, {attemptId: current.id, operator});
}

function conclude(state, order, input, at) {
  allow(order, ['running']);
  const current = order.attempts.at(-1);
  requireRule(['made', 'failed'].includes(input.outcome), 'invalid_input', '请选择试制结果');
  const failed = input.outcome === 'failed';
  const note = failed || input.note ? text(input.note, '试制说明', 200) : '';
  finish(state, current.stationId, current.id, at);
  current.closedAt = at;
  current.outcome = {value: input.outcome, note};
  current.status = failed ? 'failed' : 'checking';
  order.phase = current.status;
  notice(order, input.outcome, at, {attemptId: current.id, note});
}

function cancel(state, order, input, at) {
  allow(order, ['draft', 'reserved', 'failed']);
  const reason = text(input.reason, '撤单原因', 120);
  const current = order.attempts.at(-1);
  if (order.phase === 'reserved') {
    settle(state, current.id, current.material, 'released');
    current.status = 'canceled';
    current.closedAt = at;
  }
  order.phase = 'canceled';
  notice(order, 'canceled', at, {reason});
}

const transitions = {
  plan,
  start,
  conclude,
  cancel,
  inspect(state, order, input, at) {
    allow(order, ['checking']);
    certify(order, order.attempts.at(-1), input, methods[order.method], at);
  },
  handoff(state, order, input, at) {
    allow(order, ['accepted']);
    const receipt = text(input.receipt, '签收编号', 40);
    const used = Object.values(state.orders).some(candidate =>
      candidate.attempts.some(attempt => attempt.handoff?.receipt === receipt));
    requireRule(!used, 'receipt_used', '签收编号已用于另一笔交接', 409);
    dispatch(order, order.attempts.at(-1), input, at);
  },
};

export function apply(state, action, input, at) {
  if (action === 'create') return create(state, input, at);
  if (action === 'station') return setStation(state, input, at);
  requireRule(Object.hasOwn(transitions, action), 'unknown_action', '此操作不存在', 404);
  const order = entry(state.orders, input.orderId, '工单');
  transitions[action](state, order, input, at);
  return {orderId: order.id};
}
