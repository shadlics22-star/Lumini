'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateBackup, commitBackup } = require('../backup-security.js');

const keys = ['products', 'movements', 'clients', 'operators', 'settings', 'requests', 'audit', 'counts', 'metadata'];
const defaults = {
  products: [], movements: [], clients: [], operators: [], settings: { operator: '' },
  requests: [], audit: [], counts: [], metadata: { version: 3 }
};
function fixture() {
  return {
    products: [
      { id: 'p1', description: 'Produto 1', batches: [{ id: 'b1', qty: 7, lot: '', expiry: '', location: '' }] },
      { id: 'p2', description: 'Produto 2', batches: [{ id: 'b2', qty: 3, lot: '', expiry: '', location: '' }] }
    ],
    movements: [{ id: 'm1', productId: 'p1', type: 'saída', qty: 2, delta: -2, batchId: 'b1' }],
    clients: [], operators: [], settings: {}, requests: [], audit: [], counts: [], metadata: { version: 3 }
  };
}
function fakeStorage() {
  const data = new Map([['sentinel', 'keep me']]);
  return {
    getItem: key => data.has(key) ? data.get(key) : null,
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: key => data.delete(key),
    snapshot: () => Object.fromEntries(data)
  };
}
function rejectsWithoutWrite(change, pattern) {
  const data = fixture();
  change(data);
  const storage = fakeStorage(), before = storage.snapshot();
  assert.throws(() => commitBackup(data, keys, defaults, 3, storage), pattern);
  assert.deepEqual(storage.snapshot(), before);
}

test('recusa quantidade de saída e delta semanticamente incompatíveis antes de gravar', () => {
  rejectsWithoutWrite(data => { data.movements[0].qty = 2; data.movements[0].delta = 99; }, /Quantidade e diferença incompatíveis|Sinal da diferença incompatível/);
  rejectsWithoutWrite(data => { data.movements[0].qty = 2; data.movements[0].delta = 2; }, /Sinal da diferença incompatível/);
  rejectsWithoutWrite(data => { data.movements[0].type = 'entrada'; data.movements[0].qty = 2; data.movements[0].delta = -2; }, /Sinal da diferença incompatível/);
});

test('recusa diferença de conferência que não é contado menos registrado', () => {
  rejectsWithoutWrite(data => data.counts.push({ id: 'c1', items: [{ productId: 'gone', description: 'Snapshot', recorded: 8, counted: 5, difference: 99 }] }), /Diferença de conferência incompatível/);
  const data = fixture();
  data.counts.push({ id: 'c1', items: [
    { productId: 'deleted-product', description: 'Snapshot legado', recorded: 8, counted: 5, difference: -3 },
    { productId: 'p1', description: 'Produto 1', recorded: 4, counted: 8, difference: 4 }
  ] });
  assert.equal(validateBackup(data), true);
});

test('recusa batchId existente pertencente a outro produto, sem rejeitar lote órfão', () => {
  rejectsWithoutWrite(data => { data.movements[0].batchId = 'b2'; }, /batchId pertence a outro produto/);
  const orphanBatch = fixture();
  orphanBatch.movements[0].batchId = 'deleted-batch';
  assert.equal(validateBackup(orphanBatch), true);
  const orphanProduct = fixture();
  orphanProduct.movements[0].productId = 'deleted-product';
  orphanProduct.movements[0].batchId = 'b2';
  assert.equal(validateBackup(orphanProduct), true);
});

test('recusa total de lotes acima de MAX_SAFE_INTEGER e aceita o limite exato', () => {
  rejectsWithoutWrite(data => {
    data.products[0].batches.push({ id: 'b1b', qty: 1 });
    data.products[0].batches[0].qty = Number.MAX_SAFE_INTEGER;
  }, /Total de estoque do produto excede o limite seguro/);
  const exact = fixture();
  exact.products[0].batches[0].qty = Number.MAX_SAFE_INTEGER - 4;
  exact.products[0].batches.push({ id: 'b1b', qty: 4 });
  assert.equal(validateBackup(exact), true);
});

test('mantém compatibilidade com histórico legado de campos opcionais ausentes ou nulos', () => {
  const legacy = fixture();
  delete legacy.movements[0].qty;
  delete legacy.movements[0].delta;
  delete legacy.movements[0].batchId;
  legacy.movements[0].note = null;
  legacy.movements.push({ productId: 'deleted-product', batchId: 'deleted-batch', type: null });
  legacy.counts.push({ id: 'legacy-count', items: [{ productId: 'deleted-product', description: 'Snapshot', recorded: 2, counted: 2, difference: 0 }] });
  assert.equal(validateBackup(legacy), true);
  const restored = commitBackup(legacy, keys, defaults, 3, fakeStorage());
  assert.equal(restored.movements[0].qty, undefined);
  assert.equal(restored.movements[0].delta, undefined);
  assert.equal(restored.movements[0].note, '');
  assert.equal(restored.movements[1].productId, 'deleted-product');
});

test('ID gerado para lote legado não captura referência histórica órfã ambígua', () => {
  const legacy = fixture();
  delete legacy.products[0].batches[0].id;
  legacy.movements[0].productId = 'p2';
  legacy.movements[0].batchId = 'legacy-batch-0-0';
  assert.equal(validateBackup(legacy), true); // Referência ainda não existe no backup original.
  const restored = commitBackup(legacy, keys, defaults, 3, fakeStorage());
  assert.equal(restored.products[0].batches[0].id, 'legacy-batch-0-0-1');
  assert.equal(restored.movements[0].batchId, 'legacy-batch-0-0');
});
