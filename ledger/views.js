import {methods, phases} from '../workshop/catalog.js';
import {choices, inventory} from '../workshop/inventory.js';
import {assess, candidates} from '../workshop/stations.js';
import {dispatches} from '../workshop/custody.js';
import {entry} from '../workshop/rules.js';

const actions = {
  draft: ['plan', 'cancel'],
  reserved: ['start', 'cancel'],
  running: ['conclude'],
  failed: ['plan', 'cancel'],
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

export function board(state) {
  const orders = Object.values(state.orders).reverse();
  const counts = Object.fromEntries(Object.keys(phases).map(phase => [phase, 0]));
  for (const order of orders) counts[order.phase]++;
  return {
    revision: state.revision,
    methods: Object.values(methods).map(({id, title}) => ({id, title})),
    counts,
    orders: orders.map(summary),
    stations: Object.values(state.stations).map(({id, title, active, enabled}) => ({id, title, active, enabled})),
  };
}

export function detail(state, orderId) {
  const order = entry(state.orders, orderId, '工单');
  const method = methods[order.method];
  const attempt = order.attempts.at(-1) ?? null;
  const canPlan = actions[order.phase].includes('plan');
  const start = order.phase === 'reserved'
    ? assess(state.stations[attempt.stationId], method, order.pieces, true)
    : null;
  return {
    revision: state.revision,
    ...summary(order),
    method: method.title,
    actions: actions[order.phase],
    start,
    checks: method.checks,
    attempt,
    stationOptions: canPlan ? candidates(state, method, order.pieces) : [],
    lotOptions: canPlan ? choices(state, method, order.pieces) : [],
  };
}

const eventLabels = {
  submitted: '提交',
  reserved: '材料预留',
  started: '开工扣料',
  made: '试制结束',
  failed: '试制失败',
  accepted: '终检通过',
  rejected: '终检退回',
  delivered: '确认交接',
  canceled: '撤单',
};

export function trace(state, orderId) {
  const order = entry(state.orders, orderId, '工单');
  const related = new Set(order.attempts.map(attempt => attempt.id));
  const stationEvents = Object.values(state.stations).flatMap(station =>
    station.history.filter(event => related.has(event.attemptId) || related.has(event.active))
      .map(event => ({stationId: station.id, ...event})));
  return {
    revision: state.revision,
    order: summary(order),
    attempts: order.attempts,
    events: order.history.map(event => ({...event, label: eventLabels[event.kind]})),
    stationEvents: stationEvents.sort((a, b) => a.at.localeCompare(b.at)),
    consumption: order.attempts.reduce((sum, attempt) =>
      sum + (attempt.material.status === 'consumed' ? attempt.material.quantity : 0), 0),
  };
}

export function stock(state) {
  return {revision: state.revision, lots: inventory(state)};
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
  const header = ['版次', '工单', '样机', '尝试', '工位', '材料批', '数量', '材料状态', '结果', '检验员', '签收编号'];
  const rows = report.attempts.map(attempt => [
    report.revision, report.order.id, report.order.title, attempt.id, attempt.stationId,
    attempt.material.lotId, attempt.material.quantity, attempt.material.status,
    attempt.status, attempt.inspection?.inspector, attempt.handoff?.receipt,
  ]);
  return [header, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
