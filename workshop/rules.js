export class Rejected extends Error {
  constructor(code, message, status = 422, details = null) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function requireRule(condition, code, message, status, details) {
  if (!condition) throw new Rejected(code, message, status, details);
}

export function text(value, label, maximum = 100) {
  requireRule(typeof value === 'string', 'invalid_input', `${label}必须为文字`);
  const clean = value.trim();
  requireRule(clean.length > 0 && clean.length <= maximum && !/[\u0000-\u001f]/u.test(clean),
    'invalid_input', `${label}长度或格式无效`);
  return clean;
}

export function whole(value, label, min = 1, max = 10000) {
  requireRule(Number.isSafeInteger(value) && value >= min && value <= max,
    'invalid_input', `${label}须为 ${min} 到 ${max} 的整数`);
  return value;
}

export function entry(table, id, noun) {
  const match = typeof id === 'string' && Object.hasOwn(table, id) && table[id];
  requireRule(match, 'not_found', `找不到${noun}`, 404);
  return match;
}

export function notice(entity, kind, at, data = {}) {
  entity.history.push({kind, at, ...data});
}
