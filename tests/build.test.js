import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {compile, loadManifest} from '../delivery/build.js';
import {temporary} from './support.js';

test('构建由同一入口生成，拆包清单与双产物都能独立核验', async t => {
  const directory = await temporary(t);
  const manifest = await compile(directory);
  assert.deepEqual(await loadManifest(directory), manifest);
  assert.equal(manifest.single.entry, 'entry.js');
  assert.equal(manifest.split.entry, 'entry.js');
  assert.equal(manifest.single.chunks.length, 1);
  const optional = manifest.split.chunks.filter(chunk => chunk.dynamic);
  assert.deepEqual(optional.map(chunk => chunk.facade).sort(), ['handoffs.js', 'materials.js', 'trace.js', 'work.js']);
  const start = manifest.split.chunks.find(chunk => chunk.entry);
  assert.equal(start.imports.length, 0);
  assert.equal(start.dynamicImports.length, 4);
  assert.ok(start.gzip < manifest.single.chunks[0].gzip);
  for (const chunk of optional) {
    assert.ok(start.dynamicImports.includes(chunk.name));
    assert.match(chunk.name, /^chunks\/[a-z]+-[A-Za-z0-9_-]+\.js$/u);
    const code = await readFile(join(directory, 'split', chunk.name), 'utf8');
    assert.ok(code.length > 400);
    assert.equal(Buffer.byteLength(code), chunk.bytes);
  }
  const singleHtml = await readFile(join(directory, 'single', 'index.html'), 'utf8');
  const splitHtml = await readFile(join(directory, 'split', 'index.html'), 'utf8');
  assert.equal(singleHtml, splitHtml);
  assert.match(splitHtml, /type="module" src="\.\/entry.js"/u);
  assert.doesNotMatch(splitHtml, /modulepreload/u);
  const singleCss = await readFile(join(directory, 'single', 'style.css'), 'utf8');
  const splitCss = await readFile(join(directory, 'split', 'style.css'), 'utf8');
  assert.equal(singleCss, splitCss);
});

test('替换构建入口即使字节数相同也必须被清单识别', async t => {
  const directory = await temporary(t);
  await compile(directory);
  const entry = join(directory, 'single', 'entry.js');
  const code = await readFile(entry);
  code[0] ^= 1;
  await writeFile(entry, code);
  await assert.rejects(loadManifest(directory), /构建产物与清单不一致 entry\.js/u);
});
