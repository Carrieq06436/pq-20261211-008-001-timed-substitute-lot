import {json, mutate, RequestError} from './api.js';
import {bench} from './bench.js';
import {button, field, form, input, node, title} from './dom.js';

const extensions = {
  materials: () => import('./materials.js'),
  handoffs: () => import('./handoffs.js'),
  trace: () => import('./trace.js'),
  order: () => import('./work.js'),
};

const app = document.querySelector('#app');
const content = node('main', {class: 'layout', id: 'workshop'});
const sidebar = node('aside', {});
const panel = node('section', {class: 'workspace', 'aria-label': '办理详情'});
const notice = node('div', {class: 'feedback', role: 'status', 'aria-live': 'polite'});
const retry = button('重试原操作', () => submit(pending));
const refresh = button('刷新工作台', () => loadBoard());
const nav = node('nav', {class: 'tools', 'aria-label': '工作台视图'});
const revisionLabel = node('p', {class: 'stamp'});
nav.append(button('工单办理', () => show('order')), button('材料台账', () => show('materials')),
  button('交接清单', () => show('handoffs')), button('工位管理', () => show('stations')), refresh);
const header = node('header', {class: 'site'},
  node('div', {}, node('h1', {}, '样机试制工单台'), revisionLabel), nav);
app.append(header, node('div', {class: 'notices'}, notice, retry), content);
content.append(sidebar, panel);

let data;
let selection = {order: null, filter: 'all', view: 'order', traceRevision: null};
let pending = null;
let submitting = false;
let boardRequest;
let viewRequest;
let list;

function message(value, error = false) {
  notice.classList.toggle('warning', error);
  notice.textContent = value;
}

function lock() {
  retry.hidden = !pending;
  retry.disabled = submitting;
  content.toggleAttribute('inert', submitting);
}

function send(action, input) {
  if (submitting) return;
  if (pending) {
    message('有一项操作尚未确认，请先重试原操作。', true);
    return;
  }
  pending = {action, id: crypto.randomUUID(), data: {...input, revision: data.revision}};
  void submit(pending);
}

async function submit(operation) {
  if (!operation || submitting) return;
  submitting = true;
  lock();
  message('正在办理…');
  try {
    const receipt = await mutate(operation);
    pending = null;
    if (receipt.orderId) selection.order = receipt.orderId;
    message(receipt.replayed ? '已找回原操作回执，版次 ' + receipt.revision : '办理成功，版次 ' + receipt.revision);
    await loadBoard();
  } catch (error) {
    if (error instanceof RequestError && error.status < 500) {
      pending = null;
      message(error.message, true);
      if (error.code === 'stale_revision' || error.code === 'approval_expired') await loadBoard();
    } else {
      message('未收到确认，请用原操作编号重试。', true);
    }
  } finally {
    submitting = false;
    lock();
  }
}

function selectOrder(id) {
  selection.order = id;
  list.updateSelection(id, selection.filter);
  void show('order');
}

function selectFilter(value) {
  selection.filter = value;
  list.updateSelection(selection.order, value);
}

function openTrace(id) {
  selection.order = id;
  selection.traceRevision = data.revision;
  void show('trace');
}

async function loadBoard() {
  boardRequest?.abort();
  const request = new AbortController();
  boardRequest = request;
  refresh.disabled = true;
  try {
    const result = await json('/api/board', {signal: request.signal});
    if (request.signal.aborted) return;
    data = result;
    revisionLabel.textContent = '工单台版次 ' + data.revision;
    list = bench(data, selection, {send, open: selectOrder, filter: selectFilter});
    sidebar.replaceChildren(list.mount);
    await show(selection.view);
  } catch (error) {
    if (!request.signal.aborted) message(error.message, true);
  } finally {
    if (boardRequest === request) refresh.disabled = false;
  }
}

function manageStations() {
  return node('section', {class: 'card'}, title('工位管理', '暂停时不能开新工，已开工试次仍能办理结果。'),
    data.stations.map(station => node('article', {class: 'subcard'},
      node('h3', {}, station.title),
      node('p', {}, `${station.id} · ${station.enabled ? '开放' : '暂停'} · ${station.active ?? '空闲'}`),
      form(station.enabled ? `暂停 ${station.id}` : `恢复 ${station.id}`, values => send('station', {
        ...values, enabled: !station.enabled, stationId: station.id,
      }), [field('变更原因', input('reason', {maxlength: 100}))]))));
}

async function assemble(view, signal) {
  const {order, traceRevision} = selection;
  const {revision} = data;
  if (view === 'stations') return manageStations();
  if (view === 'order' && !order) return node('section', {class: 'empty'}, '请选择工单查看办理进度');
  const module = await extensions[view]();
  if (signal.aborted) return null;
  if (view === 'order') {
    return module.render({order, revision, signal, send, openTrace, openTransfers: () => show('handoffs')});
  }
  return module.render({
    order, signal, send,
    revision: view === 'trace' ? traceRevision : revision,
    latest: revision,
    refreshTrace() {
      selection.traceRevision = data.revision;
      void show('trace');
    },
  });
}

async function show(view) {
  if (!data) return;
  selection.view = view;
  viewRequest?.abort();
  const request = new AbortController();
  viewRequest = request;
  panel.replaceChildren(node('p', {class: 'empty'}, '正在读取办理数据…'));
  panel.setAttribute('aria-busy', 'true');
  try {
    const page = await assemble(view, request.signal);
    if (!request.signal.aborted && page) panel.replaceChildren(page);
  } catch (error) {
    if (!request.signal.aborted) panel.replaceChildren(node('p', {class: 'warning', role: 'alert'}, error.message),
      button('重试加载', () => show(view)));
  } finally {
    if (viewRequest === request) panel.removeAttribute('aria-busy');
  }
}

lock();
void loadBoard();
