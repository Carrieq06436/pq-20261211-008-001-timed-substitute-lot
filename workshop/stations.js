import {entry, notice, requireRule, text} from './rules.js';

export function assess(station, method, pieces, starting = false) {
  if (!station.methods.includes(method.id)) {
    return {ok: false, code: 'wrong_station', reason: '工位不支持该工艺'};
  }
  if (pieces > station.maxPieces) {
    return {ok: false, code: 'station_capacity', reason: '件数超过该工位单次上限'};
  }
  if (!station.enabled) {
    return {ok: false, code: 'station_closed', reason: '工位暂停接单'};
  }
  if (starting && station.active) {
    return {ok: false, code: 'station_busy', reason: '工位正在试制其他工单'};
  }
  return {ok: true};
}

export function assignment(state, id, method, pieces, starting = false) {
  const station = entry(state.stations, id, '工位');
  const decision = assess(station, method, pieces, starting);
  requireRule(decision.ok, decision.code, decision.reason, 409, {station: id});
  return station;
}

export function begin(station, attemptId, at) {
  station.active = attemptId;
  notice(station, 'started', at, {attemptId});
}

export function finish(state, id, attemptId, at) {
  const station = entry(state.stations, id, '工位');
  requireRule(station.active === attemptId, 'station_mismatch', '工位当前任务已变化', 409);
  station.active = null;
  notice(station, 'released', at, {attemptId});
}

export function setStation(state, input, at) {
  const station = entry(state.stations, input.stationId, '工位');
  requireRule(typeof input.enabled === 'boolean', 'invalid_input', '请选择开放或暂停');
  requireRule(station.enabled !== input.enabled, 'unchanged', '工位已经处于该状态', 409);
  const reason = text(input.reason, '变更原因');
  station.enabled = input.enabled;
  notice(station, input.enabled ? 'reopened' : 'paused', at, {reason, active: station.active});
  return {stationId: station.id};
}

export function candidates(state, method, pieces) {
  return Object.values(state.stations).map(station => ({
    id: station.id,
    title: station.title,
    active: station.active,
    ...assess(station, method, pieces),
  }));
}
