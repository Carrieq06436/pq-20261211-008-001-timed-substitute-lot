import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {once} from 'node:events';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {openLedger} from '../ledger/store.js';
import {workshopServer} from '../ledger/http.js';
import {loadManifest} from './build.js';
import {journey} from './journey.js';
import {cpuRate, handset, meter, network} from './measure.js';

async function compare(browser, variant, manifest) {
  // 每次办理推进 30 秒，验收脚本可以主动把时钟拨到核准到期之后。
  let now = Date.UTC(2026, 11, 11, 2, 0);
  const clock = () => {
    const at = new Date(now);
    now += 30000;
    return at;
  };
  clock.advance = milliseconds => {
    now += milliseconds;
  };
  const ledger = openLedger(':memory:', clock);
  const server = workshopServer(ledger, resolve('dist', variant));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = 'http://127.0.0.1:' + server.address().port;
  const context = await browser.newContext({...handset, baseURL: host});
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const stats = await meter(context, page, manifest.chunks);
    const result = await journey(page, host, stage => stats.capture(stage), clock);
    const measured = await stats.finish();
    return {variant, result, ...measured};
  } finally {
    await context.close();
    const stopped = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await stopped;
    ledger.close();
  }
}

function names(checkpoint) {
  return checkpoint.js.map(entry => entry.feature).sort();
}

function checkpoint(stages, name) {
  const found = stages.find(item => item.stage === name);
  assert.ok(found, '缺少验收阶段 ' + name);
  return found;
}

function assertSplit(single, split) {
  const fullStart = checkpoint(single.stages, 'first_board');
  const splitStart = checkpoint(split.stages, 'first_board');
  assert.deepEqual(names(fullStart), ['entry.js']);
  assert.deepEqual(names(splitStart), ['entry.js']);
  const work = checkpoint(split.stages, 'common_work_completed');
  assert.ok(names(work).includes('work.js'), '工单办理代码须到打开办理区时加载');
  assert.ok(splitStart.jsBodyBytes < fullStart.jsBodyBytes * 0.82,
    '拆包首屏解码脚本应比整包小至少 18%');
  assert.ok(splitStart.jsWireBytes <= 16800, '拆包首屏 JS 实际传输不得超过 16800 字节');
  assert.ok(splitStart.jsWireBytes < fullStart.jsWireBytes, '首屏传输字节应减少');
  for (const stage of single.stages.filter(item => item.stage !== 'first_board')) {
    assert.equal(stage.js.length, 0, '整包构建不应再加载首屏脚本');
  }
  assert.equal(checkpoint(single.stages, 'common_work_completed').js.length, 0);
  assert.ok(names(checkpoint(split.stages, 'first_trace')).includes('trace.js'),
    '追溯代码须到打开追溯时加载');
  assert.ok(names(checkpoint(split.stages, 'first_handoff')).includes('handoffs.js'),
    '交接代码须到打开交接时加载');
  assert.ok(names(checkpoint(split.stages, 'first_materials')).includes('materials.js'),
    '材料代码须到打开材料时加载');
  assert.equal(checkpoint(split.stages, 'final_trace').js.length, 0, '相同页面再次打开无需加载代码');
  const shifts = split.stages.reduce((sum, stage) => sum + stage.unexpectedLayoutShift, 0);
  assert.ok(shifts <= 0.02, '全程意外布局偏移不得超过 0.02');
}

const manifest = await loadManifest();
const executablePath = process.env.WORKSHOP_CHROMIUM ?? chromium.executablePath();
assert.ok(existsSync(executablePath), '预装 Chromium 不存在');
const browser = await chromium.launch({executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage']});
try {
  const results = [];
  for (const variant of ['single', 'split']) {
    results.push(await compare(browser, variant, manifest[variant]));
  }
  const [single, split] = results;
  assert.deepEqual(split.result, single.result, '整包和拆包办理及同版导出结果不同');
  assertSplit(single, split);
  const {report, prior, lots, expiry, reservedRevision} = split.result;
  assert.equal(expiry.released.reserved, 0, '到期后应释放代料额度');
  assert.equal(expiry.released.available, 12, '释放后可用量应回到完整额度');
  const cls = split.stages.reduce((sum, stage) => sum + stage.unexpectedLayoutShift, 0);
  console.log(JSON.stringify({
    browser: browser.version(),
    viewport: handset.viewport,
    network,
    cpuRate,
    measured: results.map(({variant, stages, executed}) => ({variant, stages, executed})),
    cls: Number(cls.toFixed(4)),
    business: {
      order: report.order.id, phase: report.order.phase, revision: report.revision,
      attempts: report.attempts.map(item => ({id: item.id, status: item.status, lot: item.material.lotId})),
      historic: {revision: prior.revision, phase: prior.order.phase},
      substitute: {revision: reservedRevision, order: expiry.orderId, approval: expiry.approvalId,
        expires: expiry.expires, released: expiry.released},
      materials: lots.slice(0, 2),
    },
  }, null, 2));
} finally {
  await browser.close();
}
