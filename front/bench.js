import {button, field, form, input, node, select, title} from './dom.js';

const workStates = {
  draft: '待备料',
  reserved: '已备料',
  running: '试制中',
  failed: '待复做',
  checking: '待终检',
  accepted: '待交接',
  delivered: '已交接',
  canceled: '已撤单',
};

function creation(data, send) {
  return node('details', {class: 'create-card', open: !data.orders.length},
    node('summary', {}, '新建试制单'),
    form('提交工单', values => send('create', {...values, pieces: Number(values.pieces)}), [
      field('样机名称', input('title', {maxlength: 60})),
      field('小组', input('team', {maxlength: 40})),
      field('试制工艺', select('method', data.methods)),
      field('样机件数', input('pieces', {type: 'number', min: 1, max: 8, value: 2})),
    ]));
}

function orderList(data, active, filter, open) {
  const orders = data.orders.filter(order => filter === 'all' || order.phase === filter);
  if (!orders.length) return node('p', {class: 'empty'}, '暂无这一状态的工单');
  return node('ul', {class: 'orders'}, orders.map(order =>
    node('li', {}, button('', () => open(order.id), {
      class: 'order',
      'aria-pressed': order.id === active ? 'true' : 'false',
    }))).map((row, index) => {
    const order = orders[index];
    row.firstChild.append(node('span', {}, node('strong', {}, order.title),
      node('small', {}, `${order.id} · ${order.team} · ${order.pieces} 件`)),
    node('span', {class: 'phase ' + order.phase}, order.status));
    return row;
  }));
}

export function bench(data, selection, handlers) {
  const filter = select('filter', [{id: 'all', name: '全部状态'}, ...Object.entries(workStates)
    .map(([id, name]) => ({id, name: name + ' · ' + data.counts[id]}))], selection.filter);
  filter.addEventListener('change', () => handlers.filter(filter.value));
  const list = node('div', {});
  const renderList = (active, phase) => list.replaceChildren(orderList(data, active, phase, handlers.open));
  renderList(selection.order, selection.filter);
  return {
    mount: node('section', {class: 'bench'},
      title('试制工单', '按工单备料、开工和终检。'),
      creation(data, handlers.send), field('工单状态', filter), list),
    updateSelection(active, phase) {
      renderList(active, phase);
    },
  };
}
