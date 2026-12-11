import {atRevision} from './api.js';
import {facts, field, form, input, node, title} from './dom.js';

function handoffCard(item, send) {
  const {handoff} = item;
  return node('article', {class: 'subcard'},
    node('h3', {}, item.title), facts([
      ['工单', item.id],
      ['合格试次', item.attemptId],
      ['检验员', item.inspector],
      ['交接件数', item.pieces],
    ]),
    handoff ? facts([
      ['接收人', handoff.recipient], ['接收地点', handoff.location], ['签收编号', handoff.receipt],
    ]) : form('确认样机交接', values => send('handoff', {orderId: item.id, ...values}), [
      field('接收人', input('recipient', {maxlength: 40})),
      field('接收地点', input('location', {maxlength: 60})),
      field('签收编号', input('receipt', {maxlength: 40})),
    ]));
}

export async function render({revision, signal, send, order}) {
  const {items} = await atRevision('/api/transfers', revision, signal);
  const ordered = items.toSorted((a, b) => Number(b.id === order) - Number(a.id === order));
  return node('section', {class: 'card'},
    title('样机交接', `版次 ${revision} · 显示通过终检的样机和签收记录。`),
    ordered.length ? ordered.map(item => handoffCard(item, send))
      : node('p', {class: 'empty'}, '暂无通过终检的样机'));
}
