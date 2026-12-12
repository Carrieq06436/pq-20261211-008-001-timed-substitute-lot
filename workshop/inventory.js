import {entry, requireRule} from './rules.js';

export function amounts(lot) {
  const reserved = Object.values(lot.reserved).reduce((sum, value) => sum + value, 0);
  return {
    received: lot.received,
    consumed: lot.consumed,
    reserved,
    available: lot.received - lot.consumed - reserved,
  };
}

// 标准备料要求材料规格与工艺一致；持有效代料核准时，核准单本身即可跨规格授权。
export function assessLot(lot, method, pieces, approval = null) {
  const unitsPerPiece = approval?.unitsPerPiece ?? method.unitsPerPiece;
  const quantity = unitsPerPiece * pieces;
  const {available} = amounts(lot);
  if (!approval && lot.material !== method.material) {
    return {ok: false, code: 'material_mismatch', reason: '该用料与试制工艺不匹配', quantity, available};
  }
  if (available < quantity) {
    return {ok: false, code: 'stock_short', reason: '该批材料可用量不足', quantity, available};
  }
  return {ok: true, quantity, available};
}

export function reserve(state, attempt, method, lotId, pieces, approval = null) {
  const lot = entry(state.lots, lotId, '材料批');
  const decision = assessLot(lot, method, pieces, approval);
  requireRule(decision.ok, decision.code, decision.reason, 409, {available: decision.available});
  requireRule(!Object.hasOwn(lot.reserved, attempt), 'duplicate_hold', '本次尝试已有材料预留', 409);
  lot.reserved[attempt] = decision.quantity;
  return {
    lotId,
    unitsPerPiece: approval?.unitsPerPiece ?? method.unitsPerPiece,
    quantity: decision.quantity,
    status: 'held',
    approvalId: approval?.id ?? null,
  };
}

export function settle(state, attempt, material, disposition) {
  const lot = entry(state.lots, material.lotId, '材料批');
  requireRule(material.status === 'held' && lot.reserved[attempt] === material.quantity,
    'hold_mismatch', '材料预留与当前试制记录不一致', 409);
  delete lot.reserved[attempt];
  if (disposition === 'consumed') lot.consumed += material.quantity;
  material.status = disposition;
}

export function choices(state, method, pieces) {
  return Object.values(state.lots)
    .filter(lot => lot.material === method.material)
    .map(lot => ({id: lot.id, name: lot.name, ...assessLot(lot, method, pieces)}));
}

export function substituteChoices(state) {
  return Object.values(state.lots).map(lot => ({
    id: lot.id,
    name: lot.name,
    material: lot.material,
    ...amounts(lot),
  }));
}

export function inventory(state) {
  return Object.values(state.lots).map(lot => ({
    id: lot.id,
    name: lot.name,
    material: lot.material,
    ...amounts(lot),
    reservations: Object.entries(lot.reserved).map(([attempt, quantity]) => ({attempt, quantity})),
  }));
}
