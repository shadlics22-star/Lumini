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

test('restaura clientId órfão preservando a referência sem criar cliente fictício', () => {
  const data = backup();
  data.products[0].clientId = 'deleted-client-42';
  data.clients = [];
  assert.equal(validateBackup(data), true);
  const target = storage();
  const restored = commitBackup(data, keys, defaults, 3, target);
  assert.equal(restored.products[0].clientId, 'deleted-client-42');
  assert.deepEqual(restored.clients, []);
  assert.equal(JSON.parse(target.getItem('products'))[0].clientId, 'deleted-client-42');
  assert.deepEqual(JSON.parse(target.getItem('clients')), []);
});

test('rejeita clientId órfão com tipo inválido sem escrever dados', () => {
  const data = backup();
  data.products[0].clientId = 42;
  const target = storage();
  target.setItem('sentinel', 'unchanged');
  assert.throws(() => commitBackup(data, keys, defaults, 3, target), /clientId precisa ser texto/);
  assert.equal(target.getItem('sentinel'), 'unchanged');
  assert.equal(target.getItem('products'), null);
});

test('aceita referências órfãs em histórico preservado pelo próprio app', () => {
  const data = backup();
  data.movements[0].productId = 'produto-excluido';
  data.movements[0].batchId = 'lote-excluido';
  data.requests.push({ id: 'r1', productId: 'produto-excluido', type: 'ajuste', operator: '', note: '', status: 'Pendente', at: '' });
  data.counts.push({ id: 'ct1', at: '', operator: '', items: [{ productId: 'produto-excluido', description: 'Snapshot', recorded: 2, counted: 1, difference: -1 }] });
  assert.equal(validateBackup(data), true);
});

test('backup recusa EAN malformado e qualquer duplicidade equivalente antes de gravar', () => {
  for (const field of ['ean', 'masterEan']) {
    for (const code of ['1234567', '123456789012345', '12A45678', '1234-678']) {
      const data = backup();
      data.products[0][field] = code;
      const target = storage();
      assert.throws(() => commitBackup(data, keys, defaults, 3, target), /EAN\/GTIN inválido/);
      assert.equal(target.getItem('products'), null, 'invalid backups must not write storage');
    }
  }

  const collisions = [
    data => { data.products[0].ean = '12345678'; data.products[0].masterEan = '12 345678'; },
    data => {
      data.products[0].ean = '123456789012';
      data.products.push({ ...data.products[0], id: 'p2', ean: '0123456789012', masterEan: '' });
    },
    data => {
      data.products[0].ean = '12345678';
      data.products.push({ ...data.products[0], id: 'p2', ean: '', masterEan: '12 345678' });
    },
  ];
  for (const introduceCollision of collisions) {
    const data = backup();
    introduceCollision(data);
    const target = storage();
    assert.throws(() => commitBackup(data, keys, defaults, 3, target), /EAN duplicado/);
    assert.equal(target.getItem('products'), null, 'duplicate backups must not write storage');
  }
});

test('normalização compartilhada mantém equivalência UPC-A e EAN-13 usada pelo scanner', () => {
  const { normalizeEan, validEan, eanKey, equivalentEan, prepareBackup } = require('../backup-security.js');
  assert.equal(normalizeEan(' 0 1234\t56789012 '), '0123456789012');
  assert.equal(validEan('0123456789012'), true);
  assert.equal(eanKey('0123456789012'), '123456789012');
  assert.equal(equivalentEan('0123456789012', '123456789012'), true);
  assert.equal(equivalentEan('', ''), false);

  const data = backup();
  data.products[0].ean = ' 789 1234567890 ';
  data.products[0].masterEan = ' 0 123456789012 ';
  const prepared = prepareBackup(data, keys, defaults, 3);
  assert.equal(prepared.products[0].ean, '7891234567890');
  assert.equal(prepared.products[0].masterEan, '0123456789012');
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


test('validade no backup aceita apenas data real YYYY-MM-DD ou vazia e rejeita antes de gravar', () => {
  const { validExpiry } = require('../backup-security.js');
  for (const valid of ['', '2024-02-29', '2026-12-06']) assert.equal(validExpiry(valid), true, valid);
  for (const invalid of ['not-a-date', '2026-02-30', '2025-02-29', '2026-2-06', '2026-12-06T00:00:00Z', '06/12/2026']) {
    assert.equal(validExpiry(invalid), false, invalid);
    const data = backup();
    data.products[0].batches[0].expiry = invalid;
    const target = storage();
    target.setItem('sentinel', 'unchanged');
    assert.throws(() => commitBackup(data, keys, defaults, 3, target), /Validade inválida/);
    assert.equal(target.getItem('sentinel'), 'unchanged');
    assert.equal(target.getItem('products'), null, 'invalid backup must not write any data');
  }
});
