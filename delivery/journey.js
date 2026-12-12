import assert from 'node:assert/strict';
import {firstScreen} from './startup.js';

const info = (page, name) => page.getByRole('heading', {name, exact: true});
const button = (page, name) => page.getByRole('button', {name, exact: true});

async function settled(page, minimum = 1) {
  await page.waitForFunction(bound => {
    const label = document.querySelector('.stamp')?.textContent ?? '';
    return Number(label.replace(/\D+/gu, '')) >= bound;
  }, minimum);
}

async function form(page, fields, label, root = page, expectAdvance = true) {
  for (const [name, value] of Object.entries(fields)) {
    const control = root.getByLabel(name, {exact: true});
    await control.waitFor();
    if (typeof value === 'string') await control.fill(value);
    else await control.selectOption(value.option);
  }
  const submit = root.getByRole('button', {name: label, exact: true});
  await submit.waitFor();
  assert.equal(await submit.isDisabled(), false, `${label} 应可提交`);
  const before = await status(page);
  await submit.click();
  if (expectAdvance) await settled(page, before + 1);
}

async function waitState(page, status) {
  await page.locator('.workspace .panel-heading').getByText(new RegExp(status)).waitFor();
}

async function waitFeedback(page, pattern) {
  await page.getByRole('status').filter({hasText: pattern}).waitFor();
}

async function get(page, pathname) {
  const response = await page.request.get(pathname);
  assert.ok(response.ok(), `查询 ${pathname} 返回 ${response.status()}`);
  return response.json();
}

function stamp(date) {
  return date.toISOString().slice(0, 16);
}

async function create(page, values = {}) {
  const card = page.locator('.create-card');
  if (!(await card.evaluate(element => element.open))) await card.locator('summary').click();
  await form(page, {
    样机名称: '压力测量外壳', 小组: '桥接组', 试制工艺: {option: 'milling'}, 样机件数: '2', ...values,
  }, '提交工单');
  await waitState(page, '待备料');
}

async function plan(page, station, lot, root = page, label = '确认标准备料', expectAdvance = true) {
  await form(page, lot ? {工位: {option: station}, 材料批: {option: lot}} : {工位: {option: station}}, label, root, expectAdvance);
}

async function approve(page, fields, stations) {
  const card = page.locator('.approve-card');
  await card.getByText('登记代料核准', {exact: true}).click();
  for (const [name, value] of Object.entries(fields)) {
    const control = card.getByLabel(name, {exact: true});
    if (typeof value === 'string') await control.fill(value);
    else await control.selectOption(value.option);
  }
  const boxes = card.getByRole('checkbox');
  await boxes.first().waitFor();
  const total = await boxes.count();
  for (let index = 0; index < total; index++) {
    const box = boxes.nth(index);
    if (stations.includes(await box.getAttribute('value'))) await box.check();
    else if (await box.isChecked()) await box.uncheck();
  }
  await card.getByRole('button', {name: '提交代料核准', exact: true}).click();
}

async function finish(page, value, note) {
  await form(page, {试制结果: {option: value}, 试制说明: note}, '记录试制结果');
}

async function status(page) {
  const label = await page.locator('.stamp').textContent();
  return Number(label.replace(/\D+/gu, ''));
}

async function pauseAndResume(page) {
  await button(page, '工位管理').click();
  await info(page, '工位管理').waitFor();
  const station = page.locator('.subcard').filter({has: info(page, '精细试制台')});
  await station.getByLabel('变更原因').fill('换班检查');
  await button(page, '暂停 M-01').click();
  await button(page, '恢复 M-01').waitFor();
  await button(page, '工单办理').click();
  await waitState(page, '已备料');
  assert.equal(await button(page, '开始试制').isDisabled(), true);
  await page.getByText('工位暂停接单', {exact: true}).waitFor();
  await button(page, '工位管理').click();
  await station.getByLabel('变更原因').fill('检查完成');
  await button(page, '恢复 M-01').click();
  await button(page, '暂停 M-01').waitFor();
  await button(page, '工单办理').click();
  await waitState(page, '已备料');
}

async function reserveWithLostReceipt(page) {
  let succeeded = false;
  const pattern = '**/api/actions/plan';
  const interrupt = async route => {
    const reply = await route.fetch();
    assert.equal(reply.status(), 201);
    succeeded = true;
    await route.abort('connectionreset');
  };
  await page.route(pattern, interrupt, {times: 1});
  await plan(page, 'M-01', 'B-21', page, '确认标准备料', false);
  await waitFeedback(page, /未收到确认/u);
  assert.equal(succeeded, true, '原备料实际已经提交');
  await page.unroute(pattern, interrupt);
  await button(page, '重试原操作').click();
  await waitFeedback(page, /已找回原操作回执/u);
  await waitState(page, '已备料');
  const state = await get(page, '/api/stock');
  assert.equal(state.revision, 2);
  assert.equal(state.lots.find(lot => lot.id === 'B-21').reserved, 4);
}

async function downloadCsv(page, revision) {
  const download = page.waitForEvent('download');
  await page.getByRole('link', {name: '下载此版 CSV'}).click();
  const file = await download;
  assert.equal(file.suggestedFilename(), `S-001-r${revision}.csv`);
  const stream = await file.createReadStream();
  let content = '';
  stream.setEncoding('utf8');
  for await (const chunk of stream) content += chunk;
  return content;
}

async function bumpRevision(page, current) {
  const board = await get(page, '/api/board');
  const station = board.stations.find(item => item.id === 'M-01');
  const response = await page.request.post('/api/actions/station', {
    headers: {'x-operation-id': 'shift_tick_' + current},
    data: {revision: current, stationId: 'M-01', enabled: !station.enabled, reason: '班次核对'},
  });
  assert.equal(response.status(), 201);
  return current + 1;
}

async function confirmFrozenSelection(page, csv, revision) {
  const advanced = await bumpRevision(page, revision);
  await button(page, '刷新工作台').click();
  await page.getByText('工单台版次 ' + advanced, {exact: true}).waitFor();
  const switchRevision = button(page, '切换到最新版次');
  await switchRevision.waitFor();
  await page.getByText('当前查看版次 ' + revision, {exact: true}).waitFor();
  assert.equal(await downloadCsv(page, revision), csv);
  await switchRevision.click();
  await page.getByText('当前查看版次 ' + advanced, {exact: true}).waitFor();
  const newCsv = await downloadCsv(page, advanced);
  assert.equal(newCsv.replaceAll(`"${advanced}","S-001"`, `"${revision}","S-001"`), csv);
  return advanced;
}

export async function journey(page, host, capture, clock) {
  await firstScreen(page, host, capture);
  await create(page);
  await reserveWithLostReceipt(page);
  await pauseAndResume(page);
  await form(page, {操作员: '台班一'}, '开始试制');
  await waitState(page, '试制中');
  await finish(page, 'failed', '夹具定位不稳');
  await waitState(page, '待复做');
  await capture('common_work_completed');

  await button(page, '查看该单追溯').click();
  await info(page, '压力测量外壳 · 追溯').waitFor();
  const failedRevision = await status(page);
  const early = await downloadCsv(page, failedRevision);
  assert.match(early, /"B-21","4","consumed","failed"/u);
  assert.match(early, /"2",""\r\n?$/u);
  await capture('first_trace');

  await button(page, '工单办理').click();
  await waitState(page, '待复做');
  await approve(page, {
    登记人: '材料管理岗',
    替代材料批: {option: 'B-22'},
    单件定额: '3',
    '到期时间（UTC）': '2027-06-01T00:00',
  }, ['M-02']);
  await page.getByRole('heading', {name: 'S-001-C1 · 有效', exact: true}).first().waitFor();
  const approval = await get(page, '/api/orders/S-001');
  const approvalId = approval.approvals[0].id;
  assert.deepEqual(approval.approvals[0].stationIds, ['M-02']);

  const substituted = page.locator('.plan-substitute').filter({hasText: approvalId});
  await substituted.getByRole('button', {name: '按代料核准备料', exact: true}).waitFor();
  await form(page, {工位: {option: 'M-02'}, 材料批: {option: 'B-22'}}, '按代料核准备料', substituted);
  await waitState(page, '已备料');
  const reservedRevision = await status(page);
  const reservedAttempt = (await get(page, '/api/orders/S-001')).attempt;
  assert.equal(reservedAttempt.material.lotId, 'B-22');
  assert.equal(reservedAttempt.material.unitsPerPiece, 3);
  assert.equal(reservedAttempt.material.approvalId, approvalId);
  assert.equal((await get(page, '/api/stock')).lots[1].reserved, 6);
  await capture('substitute_reserved');

  await form(page, {操作员: '多用台岗'}, '开始试制');
  await waitState(page, '试制中');
  await finish(page, 'made', '按代料工艺完成');
  await waitState(page, '待终检');
  await form(page, {检验员: '核验一', 尺寸: {option: 'yes'}, 边缘: {option: 'yes'}}, '提交终检');
  await waitState(page, '待交接');

  await button(page, '办理样机交接').click();
  await info(page, '样机交接').waitFor();
  await capture('first_handoff');
  const preHandoff = await get(page, '/api/orders/S-001/trace');
  assert.equal(preHandoff.order.phase, 'accepted');
  await form(page, {接收人: '保管员', 接收地点: '样机柜', 签收编号: 'G-16'}, '确认样机交接');
  await page.getByText('G-16', {exact: true}).waitFor();

  await button(page, '材料台账').click();
  await info(page, '材料台账').waitFor();
  await page.getByRole('row', {name: /板材 B-21/u}).waitFor();
  await capture('first_materials');
  const {lots} = await get(page, '/api/stock');
  assert.deepEqual(lots.slice(0, 2).map(lot => [lot.id, lot.consumed, lot.reserved, lot.available]),
    [['B-21', 4, 0, 14], ['B-22', 6, 0, 2]]);

  await button(page, '工单办理').click();
  await waitState(page, '已交接');
  await button(page, '查看该单追溯').click();
  await info(page, '压力测量外壳 · 追溯').waitFor();
  const finalRevision = await status(page);
  const final = await downloadCsv(page, finalRevision);
  assert.match(final, /"B-22","6","consumed","delivered","核验一","G-16"/u);
  assert.match(final, /"3","S-001-C1"/u);
  const frozen = await get(page, '/api/orders/S-001/trace?revision=' + reservedRevision);
  assert.equal(frozen.attempts.length, 2);
  assert.equal(frozen.attempts[1].material.lotId, 'B-22');
  assert.equal(frozen.attempts[1].material.unitsPerPiece, 3);
  assert.equal(frozen.attempts[1].material.status, 'held');
  const prior = await get(page, '/api/orders/S-001/trace?revision=' + failedRevision);
  const report = await get(page, '/api/orders/S-001/trace');
  assert.equal(prior.order.phase, 'failed');
  assert.equal(prior.attempts.length, 1);
  assert.equal(report.order.phase, 'delivered');
  assert.equal(report.attempts.length, 2);
  assert.equal(report.consumption, 10);
  const latest = await confirmFrozenSelection(page, final, finalRevision);
  await capture('final_trace');

  const expiry = await expireSubstitute(page, clock);
  return {early, final, prior, report, lots, approval: approvalId, reservedRevision, latest, expiry};
}

async function expireSubstitute(page, clock) {
  await button(page, '工单办理').click();
  await waitState(page, '已交接');
  await create(page, {样机名称: '连接支架', 小组: '桥接组', 试制工艺: {option: 'printing'}, 样机件数: '2'});
  const orderId = (await get(page, '/api/board')).orders[0].id;
  const base = Date.parse((await get(page, '/api/board')).updatedAt);
  const expires = stamp(new Date(base + 3600000));
  await approve(page, {
    登记人: '材料管理岗',
    替代材料批: {option: 'F-09'},
    单件定额: '2',
    '到期时间（UTC）': expires,
  }, ['P-01']);
  await page.getByRole('heading', {name: /· 有效$/u}).first().waitFor();
  const card = await get(page, '/api/orders/' + orderId);
  const approvalId = card.approvals.at(-1).id;
  assert.equal(card.approvals.at(-1).expired, false);

  const standard = page.locator('.plan-standard');
  await plan(page, 'P-01', 'F-08', standard);
  await waitState(page, '已备料');
  const switched = await get(page, '/api/stock');
  assert.equal(switched.lots.find(lot => lot.id === 'F-08').reserved, 6);
  assert.equal(switched.lots.find(lot => lot.id === 'F-09').reserved, 0);

  const substitute = page.locator('.plan-substitute').filter({hasText: approvalId});
  await form(page, {工位: {option: 'P-01'}, 材料批: {option: 'F-09'}}, '按代料核准备料', substitute);
  await waitState(page, '已备料');
  const replanned = await get(page, '/api/stock');
  assert.equal(replanned.lots.find(lot => lot.id === 'F-08').reserved, 0);
  assert.equal(replanned.lots.find(lot => lot.id === 'F-09').reserved, 4);
  assert.equal((await get(page, '/api/orders/' + orderId)).attempt.material.unitsPerPiece, 2);

  // 模拟停在旧手机页面上的操作员：服务端时钟已跨过核准到期时刻。
  clock.advance(2 * 3600000);
  await page.getByLabel('操作员', {exact: true}).fill('成型岗');
  await button(page, '开始试制').click();
  await waitFeedback(page, /该代料核准已过期/u);
  await waitState(page, '待备料');
  const released = await get(page, '/api/stock');
  assert.equal(released.lots.find(lot => lot.id === 'F-09').reserved, 0);
  assert.equal((await get(page, '/api/board')).stations.find(item => item.id === 'P-01').active, null);
  const expiredAttempt = (await get(page, '/api/orders/' + orderId)).attempt;
  assert.equal(expiredAttempt.status, 'expired');
  assert.equal(expiredAttempt.material.status, 'released');

  const standardAgain = page.locator('.plan-standard');
  await plan(page, 'P-01', 'F-08', standardAgain);
  await waitState(page, '已备料');
  await form(page, {操作员: '成型岗'}, '开始试制');
  await waitState(page, '试制中');
  await finish(page, 'made', '重新备料后继续');
  await waitState(page, '待终检');
  return {orderId, approvalId, expires, released: released.lots.find(lot => lot.id === 'F-09')};
}
