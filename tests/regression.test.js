'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function makeHarness() {
  const alerts = [];
  const elements = new Map();
  const makeElement = (id, extra = {}) => ({ id, innerHTML: '', textContent: '', value: '', addEventListener() {}, ...extra });
  elements.set('#pageTitle', makeElement('pageTitle'));
  elements.set('#app', makeElement('app'));
  elements.set('#sidebar', makeElement('sidebar', { classList: { remove() {} } }));
  elements.set('#modalRoot', makeElement('modalRoot'));
  elements.set('#restoreFile', makeElement('restoreFile'));
  elements.set('#menuToggle', makeElement('menuToggle'));
  elements.set('#scanResult', makeElement('scanResult'));
  elements.set('#auditResult', makeElement('auditResult'));
  elements.set('#auditSearch', makeElement('auditSearch'));
  const storage = new Map();
  const document = {
    querySelector(selector) { return elements.get(selector) || null; },
    querySelectorAll() { return []; },
    addEventListener() {},
    createElement() { return makeElement('created'); },
  };
  const window = { addEventListener() {}, LuminaBackupSecurity: require('../backup-security.js') };
  class TestFormData {
    constructor(form) { this.form = form; }
    get(name) { return this.form.fields[name] ?? ''; }
  }
  const context = {
    document,
    window,
    elements,
    localStorage: {
      getItem(key) { return storage.has(key) ? storage.get(key) : null; },
      setItem(key, value) { storage.set(key, String(value)); },
      removeItem(key) { storage.delete(key); },
    },
    FormData: TestFormData,
    alert(message) { alerts.push(String(message)); },
    console,
    Date,
    Math,
    JSON,
    Number,
    String,
    Object,
    Array,
    Set,
    Map,
  };
  const sourcePath = path.join(__dirname, '..', 'script.js');
  let source = fs.readFileSync(sourcePath, 'utf8');
  const finalIife = /\}\)\(\);\s*$/;
  assert.match(source, finalIife, 'script.js should end with its application IIFE');
  source = source.replace(finalIife, `
    globalThis.__test = {
      normalizeEan, validEan, saveProduct, applyScannedCode, lookup, auditLookup,
      availableStock, movementRows, dashboard, today,
      setProducts(products) { db.products = products; },
      setMovements(movements) { db.movements = movements; },
      products() { return db.products; },
      setProductForm(form) { document.querySelector = selector => selector === '#productForm' ? form : elements.get(selector) || null; },
      element(selector) { return elements.get(selector); },
    };
  })();`);
  vm.runInNewContext(source, context, { filename: sourcePath });
  return { app: context.__test, alerts };
}

function product(batches, ean = '12345678') {
  return {
    id: 'p1', description: 'Produto de teste', sku: 'SKU-1', ean,
    masterEan: '', masterQty: 0, clientId: '', location: 'A-01',
    unit: 'un.', minStock: 0, batches,
  };
}

function shiftDate(iso, days) {
  const date = new Date(`${iso}T12:00:00`);
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function productForm(ean, masterEan = '') {
  return {
    dataset: { id: '' },
    fields: {
      description: 'Produto de teste', category: '', unit: 'un.', minStock: '0',
      sku: 'SKU-1', ean, clientId: '', location: '', masterEan,
      masterQty: masterEan ? '12' : '0', notes: '',
    },
    reportValidity() { return true; },
    querySelectorAll() { return []; },
  };
}

test('EAN: salva EAN e master sem espaços e rejeita códigos malformados', () => {
  const { app, alerts } = makeHarness();
  app.setProductForm(productForm(' 12 34\t5678 ', ' 98 76\n5432 '));
  app.saveProduct();
  assert.equal(alerts.length, 0);
  assert.equal(app.products()[0].ean, '12345678');
  assert.equal(app.products()[0].masterEan, '98765432');

  for (const invalid of ['1234567', '123456789012345', '12A45678', '1234-678']) {
    const h = makeHarness();
    h.app.setProductForm(productForm(invalid));
    h.app.saveProduct();
    assert.equal(h.app.products().length, 0, `should reject ${invalid}`);
    assert.match(h.alerts[0], /EAN\/GTIN inválido/);
  }
  for (const invalidMaster of ['1234567', '123456789012345', '12A45678']) {
    const h = makeHarness();
    h.app.setProductForm(productForm('12345678', invalidMaster));
    h.app.saveProduct();
    assert.equal(h.app.products().length, 0, `should reject master EAN ${invalidMaster}`);
    assert.match(h.alerts[0], /EAN\/GTIN inválido/);
  }
});

test('EAN: rejeita duplicidade após normalizar espaços em dados legados', () => {
  const cases = [
    { existingEan: '12 345678', proposedEan: '12345678' },
    { existingMasterEan: '98 765432', proposedEan: '98765432' },
  ];
  for (const entry of cases) {
    const h = makeHarness();
    const existing = product([]);
    existing.ean = entry.existingEan || '11111111';
    existing.masterEan = entry.existingMasterEan || '';
    h.app.setProducts([existing]);
    h.app.setProductForm(productForm(entry.proposedEan));
    h.app.saveProduct();
    assert.equal(h.app.products().length, 1, 'normalized duplicate must not be saved');
    assert.match(h.alerts[0], /EAN duplicado/);
  }
});

test('EAN: leitura aceita espaços em branco, mas rejeita tamanho e caracteres inválidos', () => {
  const { app } = makeHarness();
  app.setProducts([product([])]);
  assert.equal(app.normalizeEan(' 12 34\t5678\n'), '12345678');
  assert.equal(app.applyScannedCode('12 34\t5678'), true);
  assert.match(app.element('#scanResult').innerHTML, /Produto de teste/);
  assert.equal(app.applyScannedCode('1234567'), false);
  assert.match(app.element('#scanResult').innerHTML, /Código inválido/);
  assert.equal(app.applyScannedCode('1234abcd'), false);
});

test('consulta EAN e auditoria calculam saldo disponível excluindo vencidos', () => {
  const { app } = makeHarness();
  const today = app.today();
  const batches = [
    { lot: 'vencido', qty: 4, expiry: shiftDate(today, -1) },
    { lot: 'vence hoje', qty: 3, expiry: today },
    { lot: 'futuro', qty: 5, expiry: shiftDate(today, 5) },
    { lot: 'sem validade', qty: 2, expiry: '' },
    { lot: 'zerado', qty: 0, expiry: shiftDate(today, 5) },
    { lot: 'saldo negativo', qty: -1, expiry: '' },
  ];
  const p = product(batches);
  app.setProducts([p]);
  assert.equal(app.availableStock(p), 10);
  app.lookup('12345678');
  assert.match(app.element('#scanResult').innerHTML, /Saldo disponível: <b>10 unidades/);
  assert.match(app.element('#scanResult').innerHTML, /vencido · 4 un\./, 'expired lot detail remains visible');
  app.auditLookup('12 345678');
  assert.match(app.element('#auditResult').innerHTML, />10 un\. disponíveis</);

  const expiredOnly = product([{ lot: 'antigo', qty: 9, expiry: shiftDate(today, -1) }]);
  app.setProducts([expiredOnly]);
  app.lookup('12345678');
  assert.match(app.element('#scanResult').innerHTML, /Saldo disponível: <b>0 unidades/);
  app.auditLookup('12345678');
  assert.match(app.element('#auditResult').innerHTML, />0 un\. disponíveis</);
});

test('histórico mostra sinal de ajustes sem alterar entradas e saídas', () => {
  const { app } = makeHarness();
  app.setProducts([product([])]);
  const movements = [
    { productId: 'p1', type: 'ajuste', qty: 5, delta: 5, at: '2026-01-01T12:00:00Z' },
    { productId: 'p1', type: 'ajuste', qty: 3, delta: -3, at: '2026-01-01T12:00:00Z' },
    { productId: 'p1', type: 'saída', qty: 2, delta: -2, at: '2026-01-01T12:00:00Z' },
  ];
  const rows = app.movementRows(movements);
  assert.match(rows, />\+5<\/td>/);
  assert.match(rows, />-3<\/td>/);
  assert.match(rows, />2<\/td>/, 'outgoing movement retains existing unsigned quantity');
  app.setMovements(movements);
  const recent = app.dashboard();
  assert.match(recent, /<td>\+5<\/td>/);
  assert.match(recent, /<td>-3<\/td>/);
});
