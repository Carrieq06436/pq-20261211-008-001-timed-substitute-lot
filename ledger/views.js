import {methods, phases} from '../workshop/catalog.js';
import {lapsed} from '../workshop/approvals.js';
import {amounts, choices, inventory, substituteChoices} from '../workshop/inventory.js';
import {assess, candidates} from '../workshop/stations.js';
import {dispatches} from '../workshop/custody.js';
import {entry} from '../workshop/rules.js';

const actions = {
  draft: ['plan', 'approve', 'cancel'],
  reserved: ['plan', 'start', 'approve', 'cancel'],
  running: ['conclude'],
  failed: ['plan', 'approve', 'cancel'],
  checking: ['inspect'],
  accepted: ['handoff'],
  delivered: [],
  canceled: [],
};

function summary(order) {
  return {
    id: order.id,
    title: order.title,
    team: order.team,
    pieces: order.pieces,
    phase: order.phase,
    status: phases[order.phase],
    stationId: order.attempts.at(-1)?.stationId ?? null,
    attempts: order.attempts.length,
  };
}

export function approvals(state, order) {
  const observed = state.updatedAt ?? null;
  return (order.approvals ?? []).map(approval => {
    const lot = state.lots[approval.lotId];
    return {
      ...approval,
      lotName: lot?.name ?? approval.lotId,
      expired: observed === null ? false : lapsed(approval, observed),
      available: lot ? amounts(lot).available : 0,
    };
  });
}

export function board(state) {
  const orders = Object.values(state.orders).reverse();
  const counts = Object.fromEntries(Object.keys(phases).map(phase => [phase, 0]));
  for (const order of orders) counts[order.phase]++;
  return {
    revision: state.revision,
    updatedAt: state.updatedAt ?? null,
    methods: Object.values(methods).map(({id, title}) => ({id, title})),
    counts,
    orders: orders.map(summary),
    stations: Object.values(state.stations).map(({id, title, active, enabled}) => ({id, title, active, enabled})),
  };
}

function startDecision(state, order, method, attempt) {
  const approval = attempt.material.approvalId
    ? (order.approvals ?? []).find(item => item.id === attempt.material.approvalId)
    : null;
  if (approval && state.updatedAt && lapsed(approval, state.updatedAt)) {
    return {ok: false, code: 'approval_expired', reason: '该代料核准已过期，需重新备料'};
  }
  return assess(state.stations[attempt.stationId], method, order.pieces, true);
}

export function detail(state, orderId) {
  const order = entry(state.orders, orderId, '工单');
  const method = methods[order.method];
  const attempt = order.attempts.at(-1) ?? null;
  const canPlan = actions[order.phase].includes('plan');
  const start = order.phase === 'reserved'
    ? startDecision(state, order, method, attempt)
    : null;
  return {
    revision: state.revision,
    updatedAt: state.updatedAt ?? null,
    ...summary(order),
    method: method.title,
    actions: actions[order.phase],
    start,
    checks: method.checks,
    attempt,
    approvals: approvals(state, order),
    stationOptions: canPlan ? candidates(state, method, order.pieces) : [],
    lotOptions: canPlan ? choices(state, method, order.pieces) : [],
    substituteLots: canPlan ? substituteChoices(state) : [],
  };
}

const eventLabels = {
  submitted: '提交',
  substitute_approved: '登记代料核准',
  reserved: '材料预留',
  replanned: '改签备料',
  started: '开工扣料',
  made: '试制结束',
  failed: '试制失败',
  accepted: '终检通过',
  rejected: '终检退回',
  delivered: '确认交接',
  canceled: '撤单',
  approval_expired: '代料资格失效',
};

export function trace(state, orderId) {
  const order = entry(state.orders, orderId, '工单');
  const related = new Set(order.attempts.map(attempt => attempt.id));
  const stationEvents = Object.values(state.stations).flatMap(station =>
    station.history.filter(event => related.has(event.attemptId) || related.has(event.active))
      .map(event => ({stationId: station.id, ...event})));
  return {
    revision: state.revision,
    updatedAt: state.updatedAt ?? null,
    order: summary(order),
    approvals: approvals(state, order),
    attempts: order.attempts,
    events: order.history.map(event => ({...event, label: eventLabels[event.kind]})),
    stationEvents: stationEvents.sort((a, b) => a.at.localeCompare(b.at)),
    consumption: order.attempts.reduce((sum, attempt) =>
      sum + (attempt.material.status === 'consumed' ? attempt.material.quantity : 0), 0),
  };
}

export function stock(state) {
  return {revision: state.revision, updatedAt: state.updatedAt ?? null, lots: inventory(state)};
}

export function transfers(state) {
  return {revision: state.revision, items: dispatches(state)};
}

function csvCell(value) {
  let cell = String(value ?? '');
  if (/^[=+\-@\t\r\n]/u.test(cell)) cell = "'" + cell;
  return '"' + cell.replaceAll('"', '""') + '"';
}

export function traceCsv(report) {
  const header = [
    '版次', '工单', '样机', '尝试', '工位', '材料批', '数量', '材料状态', '结果', '检验员', '签收编号',
    '单件定额', '代料核准',
  ];
  const rows = report.attempts.map(attempt => [
    report.revision, report.order.id, report.order.title, attempt.id, attempt.stationId,
    attempt.material.lotId, attempt.material.quantity, attempt.material.status,
    attempt.status, attempt.inspection?.inspector, attempt.handoff?.receipt,
    attempt.material.unitsPerPiece, attempt.material.approvalId,
  ]);
  return [header, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
