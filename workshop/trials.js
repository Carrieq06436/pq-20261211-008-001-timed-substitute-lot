import {methods} from './catalog.js';
import {lapsed, locate, register} from './approvals.js';
import {amounts, reserve, settle} from './inventory.js';
import {assignment, begin, finish, setStation} from './stations.js';
import {certify, dispatch} from './custody.js';
import {Rejected, entry, notice, requireRule, text, whole} from './rules.js';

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

// 代料预留超过核准到期时间仍未开工时，释放占用的额度并把工单退回待备料。
export function expireReservations(state, at) {
  const expired = new Set();
  for (const order of Object.values(state.orders)) {
    if (order.phase !== 'reserved') continue;
    const attempt = order.attempts.at(-1);
    const material = attempt?.material;
    if (material?.status !== 'held' || !material.approvalId) continue;
    const approval = (order.approvals ?? []).find(item => item.id === material.approvalId);
    if (!approval || !lapsed(approval, at)) continue;
    settle(state, attempt.id, material, 'released');
    attempt.status = 'expired';
    attempt.closedAt = at;
    order.phase = 'draft';
    notice(order, 'approval_expired', at, {
      attemptId: attempt.id,
      approvalId: approval.id,
      lotId: material.lotId,
      quantity: material.quantity,
    });
    expired.add(order.id);
  }
  return expired;
}

function selection(state, order, input, at) {
  const method = methods[order.method];
  const station = assignment(state, input.stationId, method, order.pieces);
  if (input.approvalId === undefined || input.approvalId === null || input.approvalId === '') {
    return {method, station, unitsPerPiece: method.unitsPerPiece, approval: null};
  }
  const approval = locate(order, input.approvalId);
  requireRule(!lapsed(approval, at), 'approval_expired', '该代料核准已过期', 409, {
    approvalId: approval.id, expiresAt: approval.expiresAt,
  });
  requireRule(approval.stationIds.includes(station.id), 'approval_station',
    '所选工位不在该代料核准的兼容范围内', 409, {
      approvalId: approval.id, stationId: station.id, stationIds: approval.stationIds,
    });
  return {method, station, unitsPerPiece: approval.unitsPerPiece, approval};
}

function plan(state, order, input, at) {
  allow(order, ['draft', 'failed', 'reserved']);
  const {method, station, unitsPerPiece, approval} = selection(state, order, input, at);
  const lotId = approval?.lotId ?? input.lotId;
  const quantity = unitsPerPiece * order.pieces;
  const lot = entry(state.lots, lotId, '材料批');
  const previous = order.phase === 'reserved' ? order.attempts.at(-1) : null;
  if (previous) {
    requireRule(previous.material.status === 'held', 'hold_mismatch',
      '当前预留已进入下一环节，不能改签', 409);
    const from = previous.material.lotId;
    if (lot.id === from) {
      if (!approval && lot.material !== method.material) {
        throw new Rejected('material_mismatch', '该用料与试制工艺不匹配', 409);
      }
      const {available} = amounts(lot);
      requireRule(available + previous.material.quantity >= quantity, 'stock_short',
        '该批材料可用量不足', 409, {available: available + previous.material.quantity});
      lot.reserved[previous.id] = quantity;
    } else {
      const material = reserve(state, previous.id, method, lotId, order.pieces, approval);
      settle(state, previous.id, previous.material, 'released');
      previous.material = material;
    }
    previous.material.unitsPerPiece = unitsPerPiece;
    if (previous.material.quantity !== quantity) previous.material.quantity = quantity;
    previous.material.approvalId = approval?.id ?? null;
    previous.stationId = station.id;
    notice(order, 'replanned', at, {
      attemptId: previous.id, from, lotId, quantity, unitsPerPiece,
      approvalId: approval?.id ?? null, stationId: station.id,
    });
    return;
  }
  const id = order.id + '/' + (order.attempts.length + 1);
  const material = reserve(state, id, method, lotId, order.pieces, approval);
  order.attempts.push({
    id, stationId: station.id, material, status: 'reserved', reservedAt: at,
  });
  order.phase = 'reserved';
  notice(order, 'reserved', at, {
    attemptId: id, stationId: station.id, lotId, quantity,
    unitsPerPiece, approvalId: approval?.id ?? null,
  });
}

function start(state, order, input, at) {
  allow(order, ['reserved']);
  const current = order.attempts.at(-1);
  const method = methods[order.method];
  if (current.material.approvalId) {
    const approval = locate(order, current.material.approvalId);
    requireRule(!lapsed(approval, at), 'approval_expired', '该代料核准已过期', 409, {
      approvalId: approval.id, expiresAt: approval.expiresAt,
    });
  }
  const station = assignment(state, current.stationId, method, order.pieces, true);
  const operator = text(input.operator, '操作员', 40);
  settle(state, current.id, current.material, 'consumed');
  begin(station, current.id, at);
  current.operator = operator;
  current.startedAt = at;
  current.status = 'running';
  current.approvalId = current.material.approvalId ?? null;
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
  if (action === 'approve') {
    const order = entry(state.orders, input.orderId, '工单');
    return {orderId: order.id, ...register(state, order, input, at)};
  }
  requireRule(Object.hasOwn(transitions, action), 'unknown_action', '此操作不存在', 404);
  const order = entry(state.orders, input.orderId, '工单');
  transitions[action](state, order, input, at);
  return {orderId: order.id};
}
