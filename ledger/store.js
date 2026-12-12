import {DatabaseSync} from 'node:sqlite';
import {newFloor} from '../workshop/catalog.js';
import {Rejected, requireRule, whole} from '../workshop/rules.js';
import {apply, expireReservations} from '../workshop/trials.js';
import {checkFloor} from './consistency.js';

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

export function openLedger(filename, clock = () => new Date()) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA busy_timeout=3000;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS revisions (
      revision INTEGER PRIMARY KEY,
      floor TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS receipts (
      id TEXT PRIMARY KEY,
      request TEXT NOT NULL,
      revision INTEGER NOT NULL REFERENCES revisions(revision),
      result TEXT NOT NULL
    );
  `);
  db.prepare('INSERT OR IGNORE INTO revisions VALUES (0, ?)').run(JSON.stringify(newFloor()));
  const current = db.prepare('SELECT floor FROM revisions ORDER BY revision DESC LIMIT 1');
  const getRevision = db.prepare('SELECT floor FROM revisions WHERE revision = ?');
  const getReceipt = db.prepare('SELECT request, result FROM receipts WHERE id = ?');
  const addRevision = db.prepare('INSERT INTO revisions VALUES (?, ?)');
  const addReceipt = db.prepare('INSERT INTO receipts VALUES (?, ?, ?, ?)');
  function read(revision = null) {
    const row = revision === null ? current.get() : getRevision.get(revision);
    if (!row) throw new Rejected('unknown_revision', '找不到该工单台版次', 404);
    return JSON.parse(row.floor);
  }

  function perform(action, operationId, envelope) {
    requireRule(typeof operationId === 'string' && /^[a-zA-Z0-9_-]{8,90}$/u.test(operationId),
      'invalid_operation', '缺少有效的操作编号', 400);
    requireRule(envelope && typeof envelope === 'object' && !Array.isArray(envelope),
      'invalid_input', '操作请求必须为对象', 400);
    const {revision, ...input} = envelope;
    whole(revision, '版次', 0, Number.MAX_SAFE_INTEGER);
    const request = JSON.stringify(canonical({action, revision, input}));
    db.exec('BEGIN IMMEDIATE');
    try {
      const previous = getReceipt.get(operationId);
      if (previous) {
        requireRule(previous.request === request, 'operation_conflict', '该操作编号已有不同内容', 409);
        db.exec('COMMIT');
        return {...JSON.parse(previous.result), replayed: true};
      }
      const floor = read();
      requireRule(revision === floor.revision, 'stale_revision', '工单台已更新，请刷新后重看可办操作',
        409, {revision: floor.revision});
      const at = clock().toISOString();
      const expired = expireReservations(floor, at);
      if (action === 'start' && expired.has(input.orderId)) {
        // 到期释放必须落版；原开工请求以同一终态回执拒绝，同编号重试得到相同结果。
        checkFloor(floor);
        floor.updatedAt = at;
        floor.revision += 1;
        const receipt = {
          revision: floor.revision, operationId, at, orderId: input.orderId,
          expired: true, released: true, error: 'approval_expired',
          message: '该代料核准已过期，原预留已释放，请重新备料',
        };
        addRevision.run(floor.revision, JSON.stringify(floor));
        addReceipt.run(operationId, request, floor.revision, JSON.stringify(receipt));
        db.exec('COMMIT');
        return {...receipt, replayed: false};
      }
      const result = apply(floor, action, input, at);
      checkFloor(floor);
      floor.updatedAt = at;
      floor.revision += 1;
      const receipt = {revision: floor.revision, operationId, at, ...result};
      addRevision.run(floor.revision, JSON.stringify(floor));
      addReceipt.run(operationId, request, floor.revision, JSON.stringify(receipt));
      db.exec('COMMIT');
      return {...receipt, replayed: false};
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return {read, perform, close: () => db.close()};
}
