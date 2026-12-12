import {atRevision, orderPath} from './api.js';
import {button, facts, field, form, input, node, select, title} from './dom.js';

function stamp(value) {
  return value ? value.replace('T', ' ').slice(0, 16) + ' UTC' : '—';
}

function approvalCard(item) {
  return node('article', {class: 'subcard approval' + (item.expired ? ' expired' : '')},
    node('h3', {}, item.id + ' · ' + (item.expired ? '已过期' : '有效')),
    facts([
      ['替代材料批', item.lotName],
      ['单件定额', item.unitsPerPiece],
      ['兼容工位', item.stationIds.join('、')],
      ['到期时间', stamp(item.expiresAt)],
      ['登记人', item.approver],
    ]));
}

function approve(detail, submit) {
  const lots = detail.substituteLots.map(item => ({
    id: item.id, name: `${item.name} · 可用 ${item.available}`,
  }));
  const stations = detail.stationOptions
    .filter(item => item.ok)
    .map(item => ({id: item.id, name: `${item.id} ${item.title}`}));
  return node('details', {class: 'create-card approve-card'},
    node('summary', {}, '登记代料核准'),
    form('提交代料核准', values => submit('approve', {
      approver: values.approver,
      lotId: values.lotId,
      unitsPerPiece: Number(values.unitsPerPiece),
      stationIds: [].concat(values.stationIds ?? []),
      expiresAt: new Date(values.expiresAt).toISOString(),
    }), [
      field('登记人', input('approver', {maxlength: 40})),
      field('替代材料批', select('lotId', lots)),
      field('单件定额', input('unitsPerPiece', {type: 'number', min: 1, max: 1000, value: 1})),
      field('到期时间（UTC）', input('expiresAt', {type: 'datetime-local'})),
      node('fieldset', {class: 'checks'}, node('legend', {}, '兼容工位'),
        stations.map(item => node('label', {},
          node('input', {type: 'checkbox', name: 'stationIds', value: item.id, checked: true}),
          ' ' + item.name))),
    ]));
}

function planForm(label, detail, submit, approval) {
  const scope = detail.stationOptions
    .filter(item => !approval || approval.stationIds.includes(item.id));
  const stations = scope.map(item => ({
    ...item,
    title: `${item.title} · ${item.ok ? item.active ? '可排程，当前忙' : item.id : item.reason}`,
  }));
  const lots = approval
    ? [{
        id: approval.lotId,
        name: approval.lotName + ' · 可用 ' + approval.available +
          ' / 所需 ' + approval.unitsPerPiece * detail.pieces,
        ok: approval.available >= approval.unitsPerPiece * detail.pieces,
      }]
    : detail.lotOptions.map(item => ({
        ...item, name: `${item.name} · 可用 ${item.available} / 所需 ${item.quantity}`,
      }));
  return form(label, values => submit('plan', approval
    ? {stationId: values.stationId, lotId: approval.lotId, approvalId: approval.id}
    : {stationId: values.stationId, lotId: values.lotId}), [
    field('工位', select('stationId', stations)),
    field('材料批', select('lotId', lots)),
  ], !stations.some(item => item.ok) || !lots.some(item => item.ok));
}

function plan(detail, submit) {
  const usable = detail.approvals.filter(item => !item.expired);
  return node('div', {class: 'plan'},
    node('div', {class: 'plan-standard'}, planForm('确认标准备料', detail, submit, null)),
    usable.map(item => node('div', {class: 'subcard plan-substitute'},
      node('h3', {}, '代料 · ' + item.lotName), approvalCard(item),
      planForm('按代料核准备料', detail, submit, item))));
}

function start(detail, submit) {
  return node('div', {},
    !detail.start.ok && node('p', {class: 'warning'}, detail.start.reason),
    form('开始试制', values => submit('start', values), [
      field('操作员', input('operator', {maxlength: 40})),
    ], !detail.start.ok));
}

function conclude(submit) {
  return form('记录试制结果', values => submit('conclude', values), [
    field('试制结果', select('outcome', [
      {id: 'made', name: '完工待终检'},
      {id: 'failed', name: '试制失败'},
    ])),
    field('试制说明', input('note', {maxlength: 200, required: false})),
  ]);
}

function inspect(detail, submit) {
  return form('提交终检', ({inspector, note, ...values}) => submit('inspect', {
    inspector,
    note,
    criteria: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value === 'yes'])),
  }), [
    field('检验员', input('inspector', {maxlength: 40})),
    ...detail.checks.map(check => field(check, select(check, [
      {id: 'yes', name: '合格'}, {id: 'no', name: '不合格'},
    ]))),
    field('检验说明', input('note', {maxlength: 200, required: false})),
  ]);
}

export function workOrder(detail, send, openTrace, openTransfers) {
  const {id, title: name, status, actions, attempt} = detail;
  const submit = (action, values) => send(action, {orderId: id, ...values});
  const phasePanel = [
    actions.includes('plan') && plan(detail, submit),
    actions.includes('start') && start(detail, submit),
    actions.includes('conclude') && conclude(submit),
    actions.includes('inspect') && inspect(detail, submit),
    actions.includes('handoff') && button('办理样机交接', openTransfers, {class: 'primary'}),
  ];
  const recent = attempt && facts([
    ['最近试次', attempt.id],
    ['工位', attempt.stationId],
    ['材料批', attempt.material.lotId],
    ['单件定额', attempt.material.unitsPerPiece],
    ['用料量', attempt.material.quantity],
    ['代料核准', attempt.material.approvalId],
    ['试制说明', attempt.outcome?.note],
    ['检验说明', attempt.inspection?.note],
  ]);
  const cancellation = actions.includes('cancel') && node('details', {},
    node('summary', {}, '撤单办理'),
    form('确认撤单', values => submit('cancel', values), [
      field('撤单原因', input('reason', {maxlength: 120})),
    ]));
  return node('article', {class: 'card'},
    title(name, `${id} · ${status}`), facts([
      ['小组', detail.team], ['工艺', detail.method], ['件数', detail.pieces],
    ]),
    recent, phasePanel,
    actions.includes('approve') && approve(detail, submit),
    detail.approvals.length > 0 && node('details', {open: true},
      node('summary', {}, '代料核准记录'), detail.approvals.map(approvalCard)),
    cancellation, button('查看该单追溯', () => openTrace(id)));
}

export async function render({order, revision, signal, send, openTrace, openTransfers}) {
  const detail = await atRevision(orderPath(order), revision, signal);
  return workOrder(detail, send, openTrace, openTransfers);
}
