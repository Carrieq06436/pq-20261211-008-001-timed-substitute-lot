import assert from 'node:assert/strict';
import test from 'node:test';
import {approved, backing, proposal, serve} from './support.js';

test('HTTP 办理完成后能按历史选择分别读取工单、材料和交接摘要', async t => {
  const app = await serve(t);
  const first = await app.post('create', proposal, 'submit_http');
  assert.equal(first.status, 201);
  const created = await first.json();
  assert.equal(created.orderId, 'S-001');
  assert.equal(created.revision, 1);
  assert.equal(first.headers.get('cache-control'), 'no-store');
  const historical = new URLSearchParams({revision: '1'});
  const plan = await app.post('plan', {orderId: created.orderId, ...backing}, 'plan_http1');
  assert.equal(plan.status, 201);
  const oldBoard = await (await app.get('/api/board?' + historical)).json();
  const currentBoard = await (await app.get('/api/board')).json();
  assert.equal(oldBoard.orders[0].status, '待备料');
  assert.equal(currentBoard.orders[0].status, '已备料');
  const oldOrder = await (await app.get('/api/orders/S-001?' + historical)).json();
  const currentOrder = await (await app.get('/api/orders/S-001')).json();
  assert.equal(oldOrder.attempt, null);
  assert.equal(currentOrder.attempt.stationId, 'M-01');
  const oldStock = await (await app.get('/api/stock?' + historical)).json();
  const currentStock = await (await app.get('/api/stock')).json();
  assert.equal(oldStock.lots[0].available, 18);
  assert.equal(currentStock.lots[0].available, 14);
  assert.deepEqual(await (await app.get('/api/transfers')).json(), {revision: 2, items: []});
});

test('HTTP 丢失原响应的客户端拿回原回执，不重复占用', async t => {
  const app = await serve(t);
  app.next('create', proposal);
  const values = {orderId: 'S-001', ...backing};
  const first = await app.post('plan', values, 'plan_http2', 1);
  assert.equal(first.status, 201);
  const result = await first.json();
  assert.equal(result.replayed, false);
  const replay = await app.post('plan', values, 'plan_http2', 1);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), {...result, replayed: true});
  const different = await app.post('plan', {...values, lotId: 'B-22'}, 'plan_http2', 1);
  assert.equal(different.status, 409);
  assert.equal((await different.json()).error, 'operation_conflict');
  const stale = await app.post('plan', values, 'plan_http3', 1);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).details.revision, 2);
  const stock = await (await app.get('/api/stock')).json();
  assert.equal(stock.lots[0].reserved, 4);
  assert.equal(stock.lots[1].reserved, 0);
});

test('CSV 下载与历史 JSON 绑定，后续签收不会串到旧版', async t => {
  const app = await serve(t);
  const orderId = approved(app);
  const old = app.read().revision;
  const before = await app.get('/api/orders/' + orderId + '/trace.csv?revision=' + old);
  assert.equal(before.status, 200);
  assert.equal(before.headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.equal(before.headers.get('content-disposition'), 'attachment; filename="S-001-r5.csv"');
  const acceptedCsv = await before.text();
  assert.match(acceptedCsv, /"B-21","4","consumed","accepted"/u);
  const submit = await app.post('handoff', {
    orderId, recipient: '项目导师', location: '接收室', receipt: 'H-19',
  }, 'handoff_http');
  assert.equal(submit.status, 201);
  const latest = await app.get('/api/orders/' + orderId + '/trace.csv');
  assert.equal(latest.headers.get('content-disposition'), 'attachment; filename="S-001-r6.csv"');
  assert.match(await latest.text(), /"delivered","检验岗位","H-19"/u);
  const repeat = await app.get('/api/orders/' + orderId + '/trace.csv?revision=' + old);
  assert.equal(await repeat.text(), acceptedCsv);
  const history = await (await app.get('/api/orders/' + orderId + '/trace?revision=' + old)).json();
  assert.equal(history.order.phase, 'accepted');
  assert.equal(history.attempts[0].handoff, undefined);
  assert.equal((await (await app.get('/api/transfers')).json()).items[0].handoff.receipt, 'H-19');
});

test('CSV 逐字段引用，保留逗号及引号并避免表达式解释', async t => {
  const app = await serve(t);
  const orderId = app.next('create', {...proposal, title: '=样机, "外壳"'}).orderId;
  app.next('plan', {orderId, ...backing});
  const summary = await (await app.get('/api/orders/' + orderId)).json();
  assert.equal(summary.title, '=样机, "外壳"');
  const reply = await app.get('/api/orders/' + orderId + '/trace.csv');
  const content = await reply.text();
  assert.equal(content.split('\r\n').length, 3);
  assert.match(content, /"2","S-001","'=样机, ""外壳""","S-001\/1"/u);
  assert.match(content, /"held","reserved","",""/u);
});

test('资源缓存规则区分入口与内容哈希模块，静态请求不读取仓库数据', async t => {
  const app = await serve(t);
  const home = await app.get('/');
  assert.equal(home.status, 200);
  assert.equal(home.headers.get('cache-control'), 'no-cache');
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
  assert.match(home.headers.get('content-security-policy'), /default-src 'self'/u);
  assert.match(await home.text(), /测试页面/u);
  const module = await app.get('/chunks/test-xyz.js');
  assert.equal(module.status, 200);
  assert.match(module.headers.get('cache-control'), /immutable/u);
  assert.match(module.headers.get('content-type'), /^text\/javascript/u);
  assert.equal(await module.text(), 'export const name = "asset";');
  for (const pathname of ['/workshop.sqlite', '/chunks/nested/test.js', '/random.js', '/chunks/.']) {
    const response = await app.get(pathname);
    assert.equal(response.status, 404);
    assert.equal((await response.json()).error, 'not_found');
  }
});

test('无效请求通过结构化错误返回并保留工单台版次', async t => {
  const app = await serve(t);
  for (const [address, status, code] of [
    ['/api/board?revision=1', 404, 'unknown_revision'],
    ['/api/board?revision=1e0', 400, 'invalid_revision'],
    ['/api/board?revision=', 400, 'invalid_revision'],
    ['/api/board?revision=9007199254740992', 400, 'invalid_revision'],
    ['/api/orders/S-009', 404, 'not_found'],
    ['/api/actions/plan', 405, 'wrong_method'],
  ]) {
    const response = await app.get(address);
    assert.equal(response.status, status);
    assert.equal((await response.json()).error, code);
  }
  const badType = await app.get('/api/actions/create', {method: 'POST', body: 'revision=0'});
  assert.equal(badType.status, 415);
  const headers = {'content-type': 'application/json', 'x-operation-id': 'field_http'};
  const malformed = await app.get('/api/actions/create', {method: 'POST', body: '{x', headers});
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error, 'invalid_json');
  const oversize = await app.get('/api/actions/create', {
    method: 'POST', body: JSON.stringify({...proposal, title: 'x'.repeat(9000)}), headers,
  });
  assert.equal(oversize.status, 413);
  assert.equal((await oversize.json()).error, 'too_large');
  const board = await (await app.get('/api/board')).json();
  assert.equal(board.revision, 0);
  assert.deepEqual(board.orders, []);
});
