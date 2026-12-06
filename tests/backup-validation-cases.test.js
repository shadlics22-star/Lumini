'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateBackup, commitBackup } = require('../backup-security.js');

const keys = ['products', 'movements', 'clients', 'operators', 'settings', 'requests', 'audit', 'counts', 'metadata'];
const defaults = {
  products: [], movements: [], clients: [], operators: [], settings: { operator: '' },
  requests: [], audit: [], counts: [], metadata: { version: 3 }
};
function backup() {
  return {
    app: 'Lumina Smart Storage', version: 1, exportedAt: '2026-12-05T12:00:00.000Z',
    products: [{ id: 'p1', description: 'Produto', category: 'Geral', unit: 'un.', minStock: 0,
      sku: '', ean: '', clientId: 'c1', location: '', masterEan: '', masterQty: 0,
      notes: '', batches: [{ id: 'b1', lot: 'L1', qty: 2, expiry: '', location: '' }] }],
    movements: [{ id: 'm1', productId: 'p1', sku: '', type: 'entrada', qty: 2, delta: 2,
      lot: 'L1', batchId: 'b1', operator: '', note: '', at: '2026-12-05T12:00:00.000Z' }],
    clients: [{ id: 'c1', name: 'Cliente', contact: '' }],
    operators: [{ id: 'o1', name: 'Operador' }], settings: { operator: '' },
    requests: [], audit: [], counts: [], metadata: { version: 3 }
  };
}
function storage() {
  const values = new Map();
  return { getItem: key => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key) };
}

test('aceita o formato exportado com opcionais nulos e os normaliza ao restaurar', () => {
  const data = backup();
  data.products[0].category = null;
  data.products[0].unit = null;
  data.products[0].minStock = null;
  data.products[0].batches[0].expiry = null;
  data.movements[0].note = null;
  data.settings.operator = null;
  data.metadata = null;
  assert.equal(validateBackup(data), true);
  const restored = commitBackup(data, keys, defaults, 3, storage());
  assert.equal(restored.products[0].category, '');
  assert.equal(restored.products[0].unit, 'un.');
  assert.equal(restored.products[0].minStock, 0);
  assert.equal(restored.products[0].batches[0].expiry, '');
  assert.equal(restored.movements[0].note, '');
  assert.equal(restored.settings.operator, '');
  assert.equal(restored.metadata.version, 3);
});

test('exige ID de produto e rejeita IDs duplicados', () => {
  const noId = backup();
  delete noId.products[0].id;
  assert.throws(() => validateBackup(noId), /products\[0\]\.id/);
  const duplicate = backup();
  duplicate.products.push({ ...duplicate.products[0] });
  assert.throws(() => validateBackup(duplicate), /duplicado/);
});

test('rejeita referência de cliente que não existe', () => {
  const data = backup();
  data.products[0].clientId = 'missing-client';
  assert.throws(() => validateBackup(data), /clientId não existe/);
});

test('aceita referências órfãs em histórico preservado pelo próprio app', () => {
  const data = backup();
  data.movements[0].productId = 'produto-excluido';
  data.movements[0].batchId = 'lote-excluido';
  data.requests.push({ id: 'r1', productId: 'produto-excluido', type: 'ajuste', operator: '', note: '', status: 'Pendente', at: '' });
  data.counts.push({ id: 'ct1', at: '', operator: '', items: [{ productId: 'produto-excluido', description: 'Snapshot', recorded: 2, counted: 1, difference: -1 }] });
  assert.equal(validateBackup(data), true);
});

test('rejeita inteiros fora do limite seguro e frações', () => {
  for (const value of [Number.MAX_SAFE_INTEGER + 1, 1.5]) {
    const data = backup();
    data.products[0].batches[0].qty = value;
    assert.throws(() => validateBackup(data), /limite seguro|inteiro não negativo/);
  }
});

test('aceita lote legado sem ID, mas recusa referência obrigatória nula e objetos perigosos', () => {
  const legacy = backup();
  delete legacy.products[0].batches[0].id;
  const restored = commitBackup(legacy, keys, defaults, 3, storage());
  assert.equal(restored.products[0].batches[0].id, 'legacy-batch-0-0');

  const missingRef = backup();
  missingRef.movements[0].productId = null;
  assert.throws(() => validateBackup(missingRef), /productId/);

  const poisoned = backup();
  const withForbiddenKey = JSON.parse('{"x":1,"__proto__":{"polluted":true}}');
  poisoned.audit.push(withForbiddenKey);
  assert.throws(() => validateBackup(poisoned), /não permitido/);
});
