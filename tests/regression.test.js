'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function makeHarness(options = {}) {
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
  if (options.products) storage.set('lumina_products', JSON.stringify(options.products));
  const math = Object.create(Math);
  let randomIndex = 0;
  if (options.randomValues?.length) math.random = () => options.randomValues[Math.min(randomIndex++, options.randomValues.length - 1)];
  const DateImpl = options.fixedNow === undefined ? Date : class extends Date { static now() { return options.fixedNow; } };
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
    Date: DateImpl,
    Math: math,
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
      normalizeEan, validEan, saveProduct, saveMovement, applyScannedCode, lookup, auditLookup,
      availableStock, movementRows, dashboard, today,
      setProducts(products) { db.products = products; },
      setMovements(movements) { db.movements = movements; },
      products() { return db.products; },
      setProductForm(form) { document.querySelector = selector => selector === '#productForm' ? form : elements.get(selector) || null; },
      setMovementForm(form) { document.querySelector = selector => selector === '#movementForm' ? form : elements.get(selector) || null; },
      setScanTarget(target) { scanTarget = target; },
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

test('EAN: bloqueia equivalência UPC-A/EAN-13 entre unitário, master e outros produtos', () => {
  const duplicateCases = [
    { existingEan: '0123456789012', proposedEan: '123456789012' },
    { existingMasterEan: '0123456789012', proposedEan: '123456789012' },
    { existingEan: '123456789012', proposedMasterEan: '0123456789012' },
  ];
  for (const entry of duplicateCases) {
    const h = makeHarness();
    const existing = product([]);
    existing.ean = entry.existingEan || '87654321';
    existing.masterEan = entry.existingMasterEan || '';
    h.app.setProducts([existing]);
    h.app.setProductForm(productForm(entry.proposedEan || '87654321', entry.proposedMasterEan || ''));
    h.app.saveProduct();
    assert.equal(h.app.products().length, 1);
    assert.match(h.alerts[0], /EAN duplicado/);
  }

  const h = makeHarness();
  h.app.setProductForm(productForm('123456789012', ' 0 123456789012 '));
  h.app.saveProduct();
  assert.equal(h.app.products().length, 0, 'unit and master UPC/EAN aliases must collide');
  assert.match(h.alerts[0], /EAN duplicado/);
});

test('EAN: scanner mantém equivalência UPC-A/EAN-13 e classifica caixa master', () => {
  const { app } = makeHarness();
  const unit = product([]);
  unit.ean = '123456789012';
  app.setProducts([unit]);
  assert.equal(app.lookup('0 123456789012')?.master, false);
  assert.match(app.element('#scanResult').innerHTML, /Produto de teste/);

  const master = product([]);
  master.ean = '87654321';
  master.masterEan = '123456789012';
  app.setProducts([master]);
  assert.equal(app.lookup('0123456789012')?.master, true);
});

test('EAN duplicado legado: todas as consultas falham fechadas, inclusive UPC/EAN equivalente', () => {
  const first = product([]);
  first.description = 'Produto A';
  first.ean = '0123456789012';
  const second = { ...product([]), id: 'p2', description: 'Produto B', ean: '123456789012' };
  const { app, alerts } = makeHarness();
  app.setProducts([first, second]);

  assert.equal(app.lookup('0123456789012'), null);
  assert.match(app.element('#scanResult').innerHTML, /duplicado.*Consulta bloqueada/i);
  assert.doesNotMatch(app.element('#scanResult').innerHTML, /Produto A|Produto B/);
  assert.equal(app.auditLookup('123456789012'), null);
  assert.match(app.element('#auditResult').innerHTML, /duplicado.*Auditoria bloqueada/i);
  assert.doesNotMatch(app.element('#auditResult').innerHTML, /Produto A|Produto B/);

  app.setScanTarget({ countMode: true });
  assert.equal(app.applyScannedCode('123456789012'), false);
  assert.match(app.element('#scanResult').innerHTML, /duplicado.*Bipagem bloqueada/i);
  app.setScanTarget({ countProduct: 'p1' });
  assert.equal(app.applyScannedCode('123456789012'), false);
  assert.match(alerts.at(-1), /EAN duplicado.*Leitura bloqueada/i);

  const before = JSON.stringify(app.products());
  const movementForm = {
    reportValidity() { return true; },
    fields: { productId: 'p1', qty: '1', type: 'entrada', batchId: '', newLot: '', expiry: '', location: '', operator: '', note: '', scannedEan: '123456789012' },
  };
  app.setMovementForm(movementForm);
  app.saveMovement();
  assert.match(alerts.at(-1), /EAN duplicado.*Movimentação bloqueada/i);
  assert.equal(JSON.stringify(app.products()), before, 'ambiguous code must not change inventory');
});

test('EAN duplicado em campos do mesmo produto também é ambíguo', () => {
  const sameProduct = product([]);
  sameProduct.ean = '123456789012';
  sameProduct.masterEan = '0123456789012';
  const { app } = makeHarness();
  app.setProducts([sameProduct]);
  assert.equal(app.lookup('0123456789012'), null);
  assert.match(app.element('#scanResult').innerHTML, /duplicado.*Consulta bloqueada/i);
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

test('migração de lotes legados evita colisões com IDs existentes entre produtos', () => {
  const fixedNow = 1700000000000;
  const randomValues = [0.123456789, 0.23456789, 0.3456789];
  const collidingId = `${fixedNow.toString(36)}-${randomValues[0].toString(36).slice(2, 8)}`;
  const first = product([
    { id: collidingId, lot: 'existente', qty: 1 },
    { lot: 'legado 1', qty: 2 },
  ]);
  const second = { ...first, id: 'p2', batches: [{ lot: 'legado 2', qty: 3 }] };
  const { app } = makeHarness({ products: [first, second], fixedNow, randomValues });
  const ids = app.products().flatMap(item => item.batches.map(batch => batch.id));
  assert.equal(ids[0], collidingId, 'IDs existentes permanecem intactos');
  assert.ok(ids[1] && ids[1] !== collidingId, 'gerador tenta novamente quando uid colide');
  assert.ok(ids[2]);
  assert.equal(new Set(ids).size, ids.length, 'IDs novos são únicos entre produtos');
});


test('lotes com ID duplicado bloqueiam movimentação sem alterar estoque', () => {
  const {app, alerts}=makeHarness();
  const p=product([{id:'mesmo',lot:'A',qty:3},{id:'mesmo',lot:'B',qty:5}]);
  app.setProducts([p]);
  const before=JSON.stringify(app.products());
  app.setMovementForm({reportValidity(){return true;},fields:{productId:'p1',qty:'1',type:'saída',batchId:'mesmo'}});
  app.saveMovement();
  assert.match(alerts.at(-1),/IDs de lote duplicados/);
  assert.equal(JSON.stringify(app.products()),before);
});
