export const methods = {
  milling: {
    id: 'milling',
    title: '外壳走刀',
    material: 'board',
    checks: ['尺寸', '边缘'],
    unitsPerPiece: 2,
  },
  printing: {
    id: 'printing',
    title: '支架成型',
    material: 'filament',
    checks: ['孔距', '承托'],
    unitsPerPiece: 3,
  },
};

const station = (id, title, methods, maxPieces) => ({
  id, title, methods, maxPieces, enabled: true, active: null, history: [],
});

const lot = (id, name, material, received) => ({
  id, name, material, received, consumed: 0, reserved: {},
});

export function newFloor() {
  return {
    revision: 0,
    nextOrder: 1,
    orders: {},
    stations: {
      'M-01': station('M-01', '精细试制台', ['milling'], 4),
      'M-02': station('M-02', '多用试制台', ['milling', 'printing'], 8),
      'P-01': station('P-01', '轻型成型台', ['printing'], 5),
    },
    lots: {
      'B-21': lot('B-21', '板材 B-21', 'board', 18),
      'B-22': lot('B-22', '板材 B-22', 'board', 8),
      'F-08': lot('F-08', '成型材 F-08', 'filament', 24),
      'F-09': lot('F-09', '成型材 F-09', 'filament', 12),
    },
  };
}

export const phases = {
  draft: '待备料',
  reserved: '已备料',
  running: '试制中',
  failed: '待复做',
  checking: '待终检',
  accepted: '待交接',
  delivered: '已交接',
  canceled: '已撤单',
};
