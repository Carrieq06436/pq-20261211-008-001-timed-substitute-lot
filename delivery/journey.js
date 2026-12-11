import assert from 'node:assert/strict';
import {firstScreen} from './startup.js';

const info = (page, name) => page.getByRole('heading', {name, exact: true});
const button = (page, name) => page.getByRole('button', {name, exact: true});

async function form(page, fields, label) {
  for (const [name, value] of Object.entries(fields)) {
    const control = page.getByLabel(name, {exact: true});
    if (typeof value === 'string') await control.fill(value);
    else await control.selectOption(value.option);
  }
  await button(page, label).click();
}

async function waitState(page, status) {
  await page.locator('.workspace .panel-heading').getByText(new RegExp(status)).waitFor();
}

async function get(page, pathname) {
  const response = await page.request.get(pathname);
  assert.ok(response.ok(), `查询 ${pathname} 返回 ${response.status()}`);
  return response.json();
}

async function create(page) {
  await form(page, {样机名称: '压力测量外壳', 小组: '桥接组', 试制工艺: {option: 'milling'}, 样机件数: '2'}, '提交工单');
  await waitState(page, '待备料');
}

async function plan(page, station, lot) {
  await form(page, {工位: {option: station}, 材料批: {option: lot}}, '确认备料');
}

async function finish(page, value, note) {
  await form(page, {试制结果: {option: value}, 试制说明: note}, '记录试制结果');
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
  await plan(page, 'M-01', 'B-21');
  await page.getByRole('status').filter({hasText: /未收到确认/u}).waitFor();
  assert.equal(succeeded, true, '原备料实际已经提交');
  await page.unroute(pattern, interrupt);
  await button(page, '重试原操作').click();
  await page.getByRole('status').filter({hasText: /已找回原操作回执/u}).waitFor();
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

async function confirmFrozenSelection(page, csv) {
  const advanced = await page.request.post('/api/actions/station', {
    headers: {'x-operation-id': 'late_shift_update'},
    data: {revision: 11, stationId: 'P-01', enabled: false, reason: '下班交接'},
  });
  assert.equal(advanced.status(), 201);
  await button(page, '刷新工作台').click();
  await page.getByText('工单台版次 12', {exact: true}).waitFor();
  const switchRevision = button(page, '切换到最新版次');
  await switchRevision.waitFor();
  await page.getByText('当前查看版次 11', {exact: true}).waitFor();
  assert.equal(await downloadCsv(page, 11), csv);
  await switchRevision.click();
  await page.getByText('当前查看版次 12', {exact: true}).waitFor();
  const newCsv = await downloadCsv(page, 12);
  assert.equal(newCsv.replaceAll('"12","S-001"', '"11","S-001"'), csv);
}

export async function journey(page, host, capture) {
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
  const early = await downloadCsv(page, 6);
  assert.match(early, /"B-21","4","consumed","failed"/u);
  await capture('first_trace');

  await button(page, '工单办理').click();
  await waitState(page, '待复做');
  await plan(page, 'M-02', 'B-22');
  await waitState(page, '已备料');
  await form(page, {操作员: '台班二'}, '开始试制');
  await waitState(page, '试制中');
  await finish(page, 'made', '样机已提交终检');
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
    [['B-21', 4, 0, 14], ['B-22', 4, 0, 4]]);
  await button(page, '工单办理').click();
  await waitState(page, '已交接');
  await button(page, '查看该单追溯').click();
  await info(page, '压力测量外壳 · 追溯').waitFor();
  const final = await downloadCsv(page, 11);
  assert.match(final, /"B-22","4","consumed","delivered","核验一","G-16"/u);
  const prior = await get(page, '/api/orders/S-001/trace?revision=6');
  const report = await get(page, '/api/orders/S-001/trace');
  assert.equal(prior.order.phase, 'failed');
  assert.equal(prior.attempts.length, 1);
  assert.equal(report.order.phase, 'delivered');
  assert.equal(report.attempts.length, 2);
  assert.equal(report.consumption, 8);
  await confirmFrozenSelection(page, final);
  await capture('final_trace');
  return {early, final, prior, report, lots};
}
