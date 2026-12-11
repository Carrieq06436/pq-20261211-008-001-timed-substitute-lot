import assert from 'node:assert/strict';

export const handset = {
  viewport: {width: 393, height: 852},
  deviceScaleFactor: 2.75,
  isMobile: true,
  hasTouch: true,
  locale: 'zh-CN',
};

export const network = {
  offline: false,
  latency: 60,
  downloadThroughput: 160 * 1024,
  uploadThroughput: 90 * 1024,
  connectionType: 'cellular3g',
};

export const cpuRate = 3;

export async function meter(context, page, chunks) {
  const session = await context.newCDPSession(page);
  await session.send('Network.enable');
  await session.send('Network.setCacheDisabled', {cacheDisabled: true});
  await session.send('Network.emulateNetworkConditions', network);
  await session.send('Emulation.setCPUThrottlingRate', {rate: cpuRate});
  const assets = new Map(chunks.map(chunk => ['/' + chunk.name, chunk]));
  const problems = [];
  const stages = [];
  const seen = new Set();
  page.on('pageerror', error => problems.push(error.message));
  await page.addInitScript(() => {
    performance.setResourceTimingBufferSize(300);
    window.layoutShifts = [];
    const observer = new PerformanceObserver(list => {
      for (const item of list.getEntries()) {
        if (!item.hadRecentInput) window.layoutShifts.push(item.value);
      }
    });
    observer.observe({type: 'layout-shift', buffered: true});
  });
  await page.coverage.startJSCoverage({resetOnNavigation: false});
  return {
    async capture(stage) {
      const rendered = await page.evaluate(() => ({
        resources: performance.getEntriesByType('resource').map(entry => ({
          url: entry.name,
          decoded: entry.decodedBodySize,
          transferred: entry.transferSize,
          responseMs: Math.round(entry.duration),
        })),
        width: document.documentElement.clientWidth,
        contentWidth: document.documentElement.scrollWidth,
        firstContentfulPaint: Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0),
        unexpectedLayoutShift: window.layoutShifts.reduce((sum, value) => sum + value, 0),
      }));
      const fresh = [];
      for (const resource of rendered.resources) {
        const url = new URL(resource.url);
        if (!assets.has(url.pathname) || seen.has(url.pathname)) continue;
        const asset = assets.get(url.pathname);
        seen.add(url.pathname);
        assert.equal(resource.decoded, asset.bytes, '实测资源正文与构建产物不同');
        assert.ok(resource.transferred >= resource.decoded, '需采集到真实资源传输');
        fresh.push({path: asset.name, feature: asset.facade, ...resource});
      }
      assert.equal(rendered.width, rendered.contentWidth, stage + ' 不应引起整页横滑');
      const checkpoint = {
        stage,
        js: fresh.map(({url, ...entry}) => entry),
        jsBodyBytes: fresh.reduce((sum, item) => sum + item.decoded, 0),
        jsWireBytes: fresh.reduce((sum, item) => sum + item.transferred, 0),
        firstContentfulPaint: rendered.firstContentfulPaint,
        unexpectedLayoutShift: Number(rendered.unexpectedLayoutShift.toFixed(4)),
      };
      stages.push(checkpoint);
      return checkpoint;
    },
    async finish() {
      const coverage = await page.coverage.stopJSCoverage();
      const executed = coverage.flatMap(entry => {
        if (!entry.url.startsWith('http')) return [];
        const path = new URL(entry.url).pathname;
        if (!assets.has(path)) return [];
        const ranges = entry.functions.flatMap(fn => fn.ranges);
        const boundaries = [...new Set(ranges.flatMap(range => [range.startOffset, range.endOffset]))].sort((a, b) => a - b);
        let usedCharacters = 0;
        for (let i = 1; i < boundaries.length; i++) {
          const start = boundaries[i - 1];
          const end = boundaries[i];
          const applicable = ranges.filter(range => range.startOffset <= start && range.endOffset >= end);
          applicable.sort((a, b) => (a.endOffset - a.startOffset) - (b.endOffset - b.startOffset));
          if (applicable[0]?.count > 0) usedCharacters += end - start;
        }
        return [{path, usedCharacters, totalCharacters: entry.source.length}];
      });
      assert.deepEqual(problems, [], '浏览器页面脚本出现异常');
      assert.ok(executed.length > 0, 'Chromium 应提供 JS 实际覆盖率');
      return {stages, executed};
    },
  };
}
