import {createServer} from 'node:http';
import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import {resolve, extname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {openLedger} from './store.js';
import {board, detail, stock, trace, traceCsv, transfers} from './views.js';
import {Rejected, requireRule} from '../workshop/rules.js';

const types = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
};

function json(response, status, value) {
  response.writeHead(status, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'});
  response.end(JSON.stringify(value));
}

async function body(request) {
  requireRule(request.headers['content-type']?.split(';')[0] === 'application/json',
    'bad_content_type', '请求内容必须使用 JSON', 415);
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= 8192) chunks.push(chunk);
  }
  requireRule(size <= 8192, 'too_large', '操作内容过长', 413);
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Rejected('invalid_json', '操作 JSON 无效', 400);
  }
}

function selectedRevision(query) {
  const revision = query.get('revision');
  if (revision === null) return null;
  requireRule(/^(0|[1-9]\d*)$/u.test(revision) && Number.isSafeInteger(Number(revision)),
    'invalid_revision', '版次格式无效', 400);
  return Number(revision);
}

async function api(request, response, url, ledger) {
  const {pathname, searchParams} = url;
  const command = pathname.match(/^\/api\/actions\/([a-z]+)$/u);
  if (command) {
    requireRule(request.method === 'POST', 'wrong_method', '此操作须提交办理请求', 405);
    const payload = await body(request);
    const receipt = ledger.perform(command[1], request.headers['x-operation-id'], payload);
    if (receipt.expired) {
      return json(response, 409, {
        error: receipt.error ?? 'approval_expired',
        message: receipt.message ?? '该代料核准已过期，原预留已释放，请重新备料',
        details: {revision: receipt.revision, orderId: receipt.orderId},
        revision: receipt.revision,
      });
    }
    return json(response, receipt.replayed ? 200 : 201, receipt);
  }
  requireRule(request.method === 'GET', 'wrong_method', '此地址只提供查询', 405);
  const floor = ledger.read(selectedRevision(searchParams));
  if (pathname === '/api/board') return json(response, 200, board(floor));
  if (pathname === '/api/stock') return json(response, 200, stock(floor));
  if (pathname === '/api/transfers') return json(response, 200, transfers(floor));
  const match = pathname.match(/^\/api\/orders\/(S-\d+)(\/(trace|trace\.csv))?$/u);
  if (!match) throw new Rejected('not_found', '找不到请求的地址', 404);
  if (!match[3]) return json(response, 200, detail(floor, match[1]));
  const report = trace(floor, match[1]);
  if (match[3] === 'trace') return json(response, 200, report);
  response.writeHead(200, {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': `attachment; filename="${match[1]}-r${floor.revision}.csv"`,
    'cache-control': 'no-store',
  });
  response.end(traceCsv(report));
}

async function asset(request, response, pathname, directory) {
  const file = pathname === '/' ? 'index.html' : pathname.slice(1);
  requireRule(request.method === 'GET' && /^(?:[a-z0-9_-]+\/)?[a-zA-Z0-9_.-]+$/u.test(file)
    && !file.split('/').some(part => part === '.' || part === '..') && types[extname(file)],
  'not_found', '找不到请求的资源', 404);
  const location = join(directory, file);
  const item = await stat(location).catch(error => {
    if (error.code === 'ENOENT') throw new Rejected('not_found', '找不到请求的资源', 404);
    throw error;
  });
  requireRule(item.isFile(), 'not_found', '找不到请求的资源', 404);
  response.writeHead(200, {
    'content-type': types[extname(file)],
    'content-length': item.size,
    'cache-control': file.startsWith('chunks/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  const stream = createReadStream(location);
  stream.on('error', () => response.destroy());
  stream.pipe(response);
}

export function workshopServer(ledger, directory) {
  return createServer(async (request, response) => {
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('content-security-policy',
      "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const url = new URL(request.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) await api(request, response, url, ledger);
      else await asset(request, response, url.pathname, directory);
    } catch (error) {
      if (error instanceof Rejected) {
        json(response, error.status, {error: error.code, message: error.message, details: error.details});
      } else {
        console.error(error);
        json(response, 500, {error: 'server_error', message: '工单台暂时无法办理，请用原操作重试'});
      }
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const variant = process.env.WORKSHOP_BUILD ?? 'split';
  if (!['single', 'split'].includes(variant)) throw new Error('不支持的构建类型');
  const ledger = openLedger(process.env.WORKSHOP_DB ?? 'workshop.sqlite');
  const server = workshopServer(ledger, resolve('dist', variant));
  server.listen(Number(process.env.PORT ?? 8080), '127.0.0.1', () =>
    console.log('试制工单台 ' + JSON.stringify(server.address())));
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => server.close(() => ledger.close()));
  }
}
