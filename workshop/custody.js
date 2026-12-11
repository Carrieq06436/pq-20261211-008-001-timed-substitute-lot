import {notice, requireRule, text} from './rules.js';

export function certify(order, attempt, input, method, at) {
  const inspector = text(input.inspector, '检验员', 40);
  const criteria = input.criteria;
  requireRule(criteria && !Array.isArray(criteria) && typeof criteria === 'object',
    'invalid_input', '请填写终检结果');
  requireRule(Object.keys(criteria).length === method.checks.length &&
    method.checks.every(key => Object.hasOwn(criteria, key) && typeof criteria[key] === 'boolean'),
    'invalid_input', '终检项目不齐全或格式无效');
  const passed = method.checks.every(key => criteria[key]);
  const note = passed && !input.note ? '' : text(input.note, '检验说明', 200);
  attempt.inspection = {
    at,
    inspector,
    checks: method.checks.map(label => ({label, passed: criteria[label]})),
    passed,
    note,
  };
  attempt.status = passed ? 'accepted' : 'rejected';
  order.phase = passed ? 'accepted' : 'failed';
  notice(order, passed ? 'accepted' : 'rejected', at, {attemptId: attempt.id, inspector, note});
}

export function dispatch(order, attempt, input, at) {
  requireRule(attempt.inspection?.passed && !attempt.handoff,
    'handoff_blocked', '该样机缺少可用的合格终检单', 409);
  const recipient = text(input.recipient, '接收人', 40);
  const location = text(input.location, '接收地点', 60);
  const receipt = text(input.receipt, '签收编号', 40);
  attempt.handoff = {at, recipient, location, receipt, pieces: order.pieces};
  attempt.status = 'delivered';
  order.phase = 'delivered';
  notice(order, 'delivered', at, {attemptId: attempt.id, recipient, location, receipt});
}

export function dispatches(state) {
  return Object.values(state.orders).flatMap(order => {
    const attempt = order.attempts.at(-1);
    if (!attempt || !['accepted', 'delivered'].includes(order.phase)) return [];
    return [{
      id: order.id,
      title: order.title,
      pieces: order.pieces,
      attemptId: attempt.id,
      inspector: attempt.inspection.inspector,
      acceptedAt: attempt.inspection.at,
      handoff: attempt.handoff ?? null,
    }];
  });
}
