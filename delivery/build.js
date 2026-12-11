import {createHash} from 'node:crypto';
import {copyFile, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync} from 'node:zlib';
import {rollup} from 'rollup';

const folder = dirname(fileURLToPath(import.meta.url));
const source = resolve(folder, '../front');
const destination = resolve(folder, '../dist');

function describe(chunk) {
  return {
    name: chunk.fileName,
    facade: chunk.facadeModuleId?.split('/').at(-1) ?? null,
    entry: chunk.isEntry,
    dynamic: chunk.isDynamicEntry,
    imports: chunk.imports,
    dynamicImports: chunk.dynamicImports,
    bytes: Buffer.byteLength(chunk.code),
    gzip: gzipSync(chunk.code).byteLength,
    sha256: createHash('sha256').update(chunk.code).digest('hex'),
  };
}

export async function compile(target = destination) {
  const emitted = {};
  const bundle = await rollup({input: join(source, 'entry.js')});
  try {
    for (const [variant, inlineDynamicImports] of [['single', true], ['split', false]]) {
      const dir = join(target, variant);
      await rm(dir, {recursive: true, force: true});
      await mkdir(dir, {recursive: true});
      const {output} = await bundle.write({
        dir,
        format: 'es',
        inlineDynamicImports,
        entryFileNames: 'entry.js',
        chunkFileNames: 'chunks/[name]-[hash].js',
      });
      for (const asset of ['index.html', 'style.css']) {
        await copyFile(join(source, asset), join(dir, asset));
      }
      const chunks = output.filter(item => item.type === 'chunk').map(describe);
      const entry = chunks.find(chunk => chunk.entry);
      if (!entry || entry.name !== 'entry.js') throw new Error('构建产物缺少入口');
      emitted[variant] = {entry: entry.name, chunks};
    }
  } finally {
    await bundle.close();
  }
  await writeFile(join(target, 'manifest.json'), JSON.stringify(emitted, null, 2));
  return emitted;
}

export async function loadManifest(target = destination) {
  const manifest = JSON.parse(await readFile(join(target, 'manifest.json'), 'utf8'));
  for (const [variant, data] of Object.entries(manifest)) {
    for (const chunk of data.chunks) {
      const file = await readFile(join(target, variant, chunk.name));
      if (file.byteLength !== chunk.bytes ||
          createHash('sha256').update(file).digest('hex') !== chunk.sha256) {
        throw new Error('构建产物与清单不一致 ' + chunk.name);
      }
    }
  }
  return manifest;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const manifest = await compile();
  for (const [variant, {chunks}] of Object.entries(manifest)) {
    const totals = chunks.reduce((value, chunk) => ({
      bytes: value.bytes + chunk.bytes,
      gzip: value.gzip + chunk.gzip,
    }), {bytes: 0, gzip: 0});
    console.log(JSON.stringify({variant, files: chunks.length, ...totals}));
  }
}
