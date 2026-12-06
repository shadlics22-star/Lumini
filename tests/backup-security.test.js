'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { escapeHTML, validateBackup, commitBackup } = require('../backup-security.js');

const keys = ['products', 'movements', 'clients', 'operators', 'settings', 'requests', 'audit', 'counts', 'metadata'];
const defaults = {
  products: [], movements: [], clients: [], operators: [], settings: { operator: '' },
  requests: [], audit: [], counts: [], metadata: { version: 3 }
};

function exportedBackup() {
  return {
    app: 'Lumina Smart Storage', version: 1, exportedAt: '2026-12-05T12:00:00.000Z',
    products: [{
      id: 'p-1', description: 'Sabonete', category: 'Higiene', unit: 'un.', minStock: 2,
      sku: 'SKU-1', ean: '7891234567890', clientId: 'c-1', location: 'A-1',
      masterEan: '', masterQty: 0, notes: '',
      batches: [{ id: 'b-1', lot: 'L-1', qty: 7, expiry: '2027-01-01', location: 'A-1' }]
    }],
    movements: [{ id: 'm-1', productId: 'p-1', sku: 'SKU-1', type: 'saída', qty: 2, delta: -2, lot: 'L-1', batchId: 'b-1', operator: 'Ana', note: '', at: '2026-12-05T11:00:00.000Z' }],
    clients: [{ id: 'c-1', name: 'Cliente', contact: 'cliente@example.test' }],
    operators: [{ id: 'o-1', name: 'Ana' }], settings: { operator: 'Ana' },
    requests: [{ id: 'r-1', type: 'ajuste', productId: 'p-1', operator: 'Ana', note: 'Conferir', status: 'Pendente', at: '2026-12-05T11:00:00.000Z' }],
    audit: [{ id: 'a-1', action: 'Backup', detail: 'Teste', at: '2026-12-05T11:00:00.000Z' }],
    counts: [{ id: 'c-nt-1', at: '2026-12-05T11:00:00.000Z', operator: 'Ana', items: [{ productId: 'p-1', description: 'Sabonete', recorded: 7, counted: 6, difference: -1 }] }],
    metadata: { version: 3 }
  };
}

function fakeStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem(key) { return data.has(key) ? data.get(key) : null; },
    setItem(key, value) { data.set(key, String(value)); },
    removeItem(key) { data.delete(key); },
    snapshot() { return Object.fromEntries(data); }
  };
}

function seedStorage() {
  return fakeStorage(Object.fromEntries(keys.map((key, index) => [key, JSON.stringify({ existing: index })])));
}

test('backup válido exportado restaura e faz roundtrip sem perder dados', () => {
  const data = JSON.parse(JSON.stringify(exportedBackup()));
  const storage = fakeStorage();
  const restored = commitBackup(data, keys, defaults, 3, storage);
  const loaded = Object.fromEntries(keys.map(key => [key, JSON.parse(storage.getItem(key))]));
  assert.deepEqual(loaded, restored);
  assert.equal(loaded.products[0].batches[0].qty, 7);
  assert.equal(loaded.movements[0].delta, -2);
  assert.equal(loaded.counts[0].items[0].difference, -1);
});

test('backup incompleto é recusado sem alterar nenhum valor armazenado', () => {
  const storage = seedStorage();
  const before = storage.snapshot();
  const invalid = exportedBackup();
  delete invalid.audit;
  assert.throws(() => commitBackup(invalid, keys, defaults, 3, storage), /audit/);
  assert.deepEqual(storage.snapshot(), before);
});

test('quantidade de lote negativa é recusada sem alterar dados existentes', () => {
  const storage = seedStorage();
  const before = storage.snapshot();
  const invalid = exportedBackup();
  invalid.products[0].batches[0].qty = -1;
  assert.throws(() => commitBackup(invalid, keys, defaults, 3, storage), /inteiro não negativo/);
  assert.deepEqual(storage.snapshot(), before);
});

test('lote nulo é recusado sem alterar dados existentes', () => {
  const storage = seedStorage();
  const before = storage.snapshot();
  const invalid = exportedBackup();
  invalid.products[0].batches[0] = null;
  assert.throws(() => commitBackup(invalid, keys, defaults, 3, storage), /nulo inválido/);
  assert.deepEqual(storage.snapshot(), before);
});

test('texto HTML importado permanece texto e é escapado antes de renderizar', () => {
  const storage = fakeStorage();
  const data = exportedBackup();
  data.products[0].description = '<img src=x onerror=alert(1)>';
  assert.equal(validateBackup(data), true);
  commitBackup(data, keys, defaults, 3, storage);
  assert.equal(JSON.parse(storage.getItem('products'))[0].description, '<img src=x onerror=alert(1)>');
  assert.equal(escapeHTML(data.products[0].description), '&lt;img src=x onerror=alert(1)&gt;');
  assert.equal(escapeHTML('" onmouseover="alert(1)'), '&quot; onmouseover=&quot;alert(1)');
});

test('backup legado válido sem metadados mantém os defaults e recebe IDs de lote', () => {
  const legacy = exportedBackup();
  delete legacy.metadata;
  delete legacy.products[0].category;
  delete legacy.products[0].unit;
  delete legacy.products[0].minStock;
  delete legacy.products[0].batches[0].id;
  const restored = commitBackup(legacy, keys, defaults, 3, fakeStorage());
  assert.equal(restored.metadata.version, 3);
  assert.equal(restored.products[0].category, '');
  assert.equal(restored.products[0].unit, 'un.');
  assert.equal(restored.products[0].minStock, 0);
  assert.match(restored.products[0].batches[0].id, /^legacy-batch-0-0$/);
});

test('ID legado evita colisão com lote explícito de outro produto e atribui IDs globais únicos', () => {
  const legacy = exportedBackup();
  delete legacy.products[0].batches[0].id;
  legacy.products[0].batches.push({ lot: 'L-1B', qty: 0, expiry: '', location: '' });
  legacy.products.push({
    ...legacy.products[0], id: 'p-2', description: 'Outro produto', ean: '', masterEan: '',
    batches: [{ id: 'legacy-batch-0-0', lot: 'L-2', qty: 1, expiry: '', location: '' }]
  });
  const restored = commitBackup(legacy, keys, defaults, 3, fakeStorage());
  const ids = restored.products.flatMap(product => product.batches.map(batch => batch.id));
  assert.equal(restored.products[0].batches[0].id, 'legacy-batch-0-0-1');
  assert.equal(restored.products[0].batches[1].id, 'legacy-batch-0-1');
  assert.equal(restored.products[1].batches[0].id, 'legacy-batch-0-0');
  assert.equal(new Set(ids).size, ids.length);
});

test('lotes explícitos com IDs repetidos entre produtos são recusados sem escrita', () => {
  const data = exportedBackup();
  data.products.push({ ...data.products[0], id: 'p-2', ean: '', masterEan: '', batches: [ { ...data.products[0].batches[0] } ] });
  const storage = seedStorage();
  const before = storage.snapshot();
  assert.throws(() => commitBackup(data, keys, defaults, 3, storage), /duplicado/);
  assert.deepEqual(storage.snapshot(), before);
});

test('falha de escrita recupera todos os valores persistidos já substituídos', () => {
  const base = seedStorage();
  const before = base.snapshot();
  let failOnce = true;
  const storage = {
    getItem: (...args) => base.getItem(...args),
    setItem(key, value) { if (key === 'audit' && failOnce) { failOnce = false; throw new Error('quota exceeded'); } base.setItem(key, value); },
    removeItem: (...args) => base.removeItem(...args)
  };
  assert.throws(() => commitBackup(exportedBackup(), keys, defaults, 3, storage), /quota exceeded/);
  assert.deepEqual(base.snapshot(), before);
});

test('falha ao ler armazenamento impede escrita parcial', () => {
  const base = seedStorage();
  const before = base.snapshot();
  const storage = {
    getItem(key) { if (key === 'settings') throw new Error('storage unavailable'); return base.getItem(key); },
    setItem: (...args) => base.setItem(...args),
    removeItem: (...args) => base.removeItem(...args)
  };
  assert.throws(() => commitBackup(exportedBackup(), keys, defaults, 3, storage), /storage unavailable/);
  assert.deepEqual(base.snapshot(), before);
});


test('rollback de backup não sobrescreve alteração externa e avisa que recuperação falhou', () => {
  const base=seedStorage(), external='alteração externa preservada';
  const storage={getItem:key=>base.getItem(key),removeItem:key=>base.removeItem(key),setItem(key,value){if(key==='movements'){base.setItem('products',external);throw new Error('falha simulada');}base.setItem(key,value);}};
  assert.throws(()=>commitBackup(exportedBackup(),keys,defaults,3,storage),/recuperação automática do armazenamento também falhou/);
  assert.equal(base.getItem('products'),external);
});
