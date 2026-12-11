import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';

export async function firstScreen(page, host, capture) {
  const beginning = performance.now();
  const nav = await page.goto(host, {waitUntil: 'networkidle'});
  assert.equal(nav?.status(), 200);
  await page.getByRole('heading', {name: '试制工单', exact: true}).waitFor();
  await page.getByText('请选择工单查看办理进度', {exact: true}).waitFor();
  const content = await page.evaluate(() => {
    const board = performance.getEntriesByType('resource')
      .find(entry => new URL(entry.name).pathname === '/api/board');
    const navigation = performance.getEntriesByType('navigation')[0];
    const title = document.querySelector('h1');
    const newTrial = document.querySelector('input[name="title"]');
    const outline = title.getBoundingClientRect();
    return {
      boardBytes: board?.decodedBodySize ?? 0,
      boardResponseMs: Math.round(board?.responseEnd ?? 0),
      domContentLoadedMs: Math.round(navigation.domContentLoadedEventEnd),
      titleVisible: outline.top >= 0 && outline.bottom <= innerHeight,
      newTrialEditable: !newTrial.disabled && newTrial.getBoundingClientRect().height > 0,
    };
  });
  assert.ok(content.titleVisible && content.newTrialEditable, '移动页首屏应能直接开始办理');
  assert.ok(content.boardBytes > 0, '需记录到首屏工单请求');
  const checkpoint = await capture('first_board');
  checkpoint.board = content;
  checkpoint.readyObservedMs = Math.round(performance.now() - beginning);
}
