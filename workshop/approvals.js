import {entry, notice, requireRule, text, whole} from './rules.js';

export const approvalPhases = ['draft', 'reserved', 'failed'];

export function lapsed(approval, at) {
  return Date.parse(at) >= Date.parse(approval.expiresAt);
}

export function register(state, order, input, at) {
  requireRule(approvalPhases.includes(order.phase), 'phase_conflict',
    '该工单状态下不能登记代料核准', 409, {phase: order.phase});
  const approver = text(input.approver, '登记人', 40);
  const lot = entry(state.lots, input.lotId, '材料批');
  const unitsPerPiece = whole(input.unitsPerPiece, '单件定额', 1, 1000);
  requireRule(Array.isArray(input.stationIds) && input.stationIds.length > 0,
    'invalid_input', '请选择代料兼容工位');
  const stationIds = [...new Set(input.stationIds)];
  requireRule(stationIds.every(id => typeof id === 'string'), 'invalid_input', '兼容工位格式无效');
  for (const id of stationIds) {
    const station = entry(state.stations, id, '工位');
    requireRule(station.methods.includes(order.method), 'wrong_station',
      '工位不支持该工单工艺，不能登记为代料兼容工位', 409, {station: id});
  }
  const raw = text(input.expiresAt, '到期时间', 40);
  const expires = Date.parse(raw);
  requireRule(Number.isFinite(expires), 'invalid_input', '到期时间格式无效');
  requireRule(expires > Date.parse(at), 'invalid_expiry', '到期时间必须晚于当前时间', 409);
  const approval = {
    id: order.id + '-C' + ((order.approvals?.length ?? 0) + 1),
    lotId: lot.id,
    unitsPerPiece,
    stationIds,
    expiresAt: new Date(expires).toISOString(),
    approver,
    createdAt: at,
  };
  (order.approvals ??= []).push(approval);
  notice(order, 'substitute_approved', at, {
    approvalId: approval.id, lotId: lot.id, unitsPerPiece,
    stationIds: approval.stationIds, expiresAt: approval.expiresAt, approver,
  });
  return {approvalId: approval.id};
}

export function locate(order, id) {
  const approval = typeof id === 'string' && (order.approvals ?? []).find(item => item.id === id);
  requireRule(approval, 'not_found', '找不到该工单的代料核准', 404);
  return approval;
}
