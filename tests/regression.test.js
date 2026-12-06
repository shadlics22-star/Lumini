'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function makeHarness(options = {}) {
  const alerts = [];
  const downloads = [];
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
  elements.set('#countOperator', makeElement('countOperator'));
  const queryResults = new Map();
  const storage = options.storage || new Map();
  if (options.products && !storage.has('lumina_products')) storage.set('lumina_products', JSON.stringify(options.products));
  const locks = options.noLocks ? null : (options.locks || { request(_name, _options, callback) { return callback(); } });
  const math = Object.create(Math);
  let randomIndex = 0;
  if (options.randomValues?.length) math.random = () => options.randomValues[Math.min(randomIndex++, options.randomValues.length - 1)];
  const DateImpl = options.fixedNow === undefined ? Date : class extends Date { static now() { return options.fixedNow; } };
  const document = {
    querySelector(selector) { return elements.get(selector) || null; },
    querySelectorAll(selector) { return queryResults.get(selector) || []; },
    addEventListener() {},
    createElement() { const el=makeElement('created');el.click=()=>downloads.push({name:el.download,text:el.href?.parts?.join('')||''});return el; },
  };
  const window = { addEventListener() {}, LuminaBackupSecurity: require('../backup-security.js') };
  class TestFormData {
    constructor(form) { this.form = form; }
    get(name) { return this.form.fields[name] ?? ''; }
  }
  const context = {
    document,
    window,
    navigator: { locks },
    elements,
    queryResults,
    localStorage: {
      getItem(key) { return storage.has(key) ? storage.get(key) : null; },
      setItem(key, value) { storage.set(key, String(value)); },
      removeItem(key) { storage.delete(key); },
    },
    FormData: TestFormData,
    Blob: class TestBlob { constructor(parts) { this.parts=parts; } },
    URL: { createObjectURL(blob) { return blob; }, revokeObjectURL() {} },
    setTimeout() {},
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
      normalizeEan, validEan, applyScannedCode,
      saveProduct(...args) { return withStorageLock(() => saveProduct(...args)); },
      saveMovement(...args) { return withStorageLock(() => saveMovement(...args)); },
      saveCount(...args) { return withStorageLock(() => saveCount(...args)); },
      lookup(...args) { return withStorageLock(() => lookup(...args)); },
      auditLookup(...args) { return withStorageLock(() => auditLookup(...args)); },
      withStorageLock,
      openMovement, total, movementRows, dashboard, today, csvCell, exportInventory, exportMovements, exportBackup,
      allocateByOrder, orderedBatches, movementBatchOptions, movementBatchHint,
      setProducts(products) { db.products = products; },
      setMovements(movements) { db.movements = movements; },
      products() { return db.products; },
      movements() { return db.movements; },
      audit() { return db.audit; },
      setProductForm(form) { document.querySelector = selector => selector === '#productForm' ? form : elements.get(selector) || null; },
      setMovementForm(form) { document.querySelector = selector => selector === '#movementForm' ? form : elements.get(selector) || null; },
      setCountInputs(inputs) { queryResults.set('.count-qty', inputs); },
      setScanTarget(target) { scanTarget = target; },
      element(selector) { return elements.get(selector); },
    };
  })();`);
  vm.runInNewContext(source, context, { filename: sourcePath });
  return { app: context.__test, alerts, storage, downloads };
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

test('novo produto aceita estoque sem identificação de lote ou validade e gera histórico por ID', () => {
  const { app, alerts } = makeHarness();
  const form = productForm('12345678');
  const values = { '.batch-lot': '', '.batch-qty': '5', '.batch-expiry': '', '.batch-location': '' };
  form.querySelectorAll = selector => selector === '.batch-line' ? [{
    dataset: { batchId: 'initial-batch' },
    querySelector(name) { return { value: values[name] }; },
  }] : [];
  app.setProductForm(form);
  app.saveProduct();
  assert.equal(alerts.length, 0);
  assert.equal(app.products()[0].batches[0].lot, '');
  assert.equal(app.products()[0].batches[0].expiry, '');
  assert.equal(app.products()[0].batches[0].qty, 5);
  assert.equal(app.movements()[0].batchId, 'initial-batch');
});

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

test('consulta EAN e auditoria exibem saldo total incluindo vencidos e sem validade', () => {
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
  assert.equal(app.total(p), 13);
  app.lookup('12345678');
  assert.match(app.element('#scanResult').innerHTML, /Saldo total, incluindo todos os lotes: <b>13 unidades/);
  assert.match(app.element('#scanResult').innerHTML, /vencido · 4 un\./, 'expired lot detail remains visible');
  app.auditLookup('12 345678');
  assert.match(app.element('#auditResult').innerHTML, />13 un\. no estoque \(todos os lotes\)</);

  const expiredOnly = product([{ lot: 'antigo', qty: 9, expiry: shiftDate(today, -1) }]);
  app.setProducts([expiredOnly]);
  app.lookup('12345678');
  assert.match(app.element('#scanResult').innerHTML, /Saldo total, incluindo todos os lotes: <b>9 unidades/);
  app.auditLookup('12345678');
  assert.match(app.element('#auditResult').innerHTML, />9 un\. no estoque \(todos os lotes\)</);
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


test('baixa automática segue a ordem cadastrada, inclui vencidos/sem validade e distribui sem saldo negativo', () => {
  const { app, alerts } = makeHarness();
  const today = app.today();
  app.setProducts([product([
    { id: 'first', lot: '', qty: 2, expiry: '' },
    { id: 'expired', lot: 'VENCIDO', qty: 4, expiry: shiftDate(today, -1) },
    { id: 'later', lot: 'POSTERIOR', qty: 5, expiry: shiftDate(today, 20) },
  ])]);
  app.setMovementForm({ reportValidity() { return true; }, fields: { productId: 'p1', qty: '5', type: 'saída', batchId: '' } });
  app.saveMovement();
  assert.equal(alerts.length, 0);
  assert.deepEqual(app.products()[0].batches.map(b => [b.id, b.qty]), [['first', 0], ['expired', 1], ['later', 5]]);
  assert.deepEqual(app.products()[0].batches.map(b => b.qty).filter(q => q < 0), []);
});

test('seleção manual permite qualquer lote existente sem fallback; ID inexistente e saldo insuficiente bloqueiam', () => {
  const scenarios = [
    { batchId: 'expired', qty: '2', ok: true },
    { batchId: 'missing', qty: '1', expected: /não pertence ao produto.*nenhuma seleção automática/i },
    { batchId: 'expired', qty: '9', expected: /Saldo insuficiente no lote selecionado/i },
  ];
  const today = new Date().toISOString().slice(0, 10);
  for (const scenario of scenarios) {
    const { app, alerts } = makeHarness();
    app.setProducts([product([
      { id: 'first', lot: 'PRIMEIRO', qty: 2, expiry: shiftDate(today, 5) },
      { id: 'expired', lot: 'VENCIDO', qty: 4, expiry: shiftDate(today, -1) },
    ])]);
    const before = JSON.stringify(app.products());
    app.setMovementForm({ reportValidity() { return true; }, fields: { productId: 'p1', qty: scenario.qty, type: 'saída', batchId: scenario.batchId } });
    app.saveMovement();
    if (scenario.ok) {
      assert.equal(alerts.length, 0);
      assert.deepEqual(app.products()[0].batches.map(b => b.qty), [2, 2]);
    } else {
      assert.match(alerts.at(-1), scenario.expected);
      assert.equal(JSON.stringify(app.products()), before);
    }
  }
});

test('baixa manual e automática não ordenam pela validade e respeitam a ordem do array', () => {
  const { app } = makeHarness();
  const batches = [
    { id: 'late', lot: 'VENCE DEPOIS', qty: 1, expiry: '2099-12-31' },
    { id: 'early', lot: 'VENCE ANTES', qty: 1, expiry: '2020-01-01' },
    { id: 'none', lot: '', qty: 1, expiry: '' },
  ];
  assert.deepEqual(Array.from(app.orderedBatches(batches), b => b.id), ['late', 'early', 'none']);
  assert.deepEqual(Array.from(app.allocateByOrder(batches, 2), x => x.batch.id), ['late', 'early']);
});

test('UI mostra lotes vencidos e sem validade selecionáveis e explica ordem cadastrada', () => {
  const { app } = makeHarness();
  const today = app.today();
  app.setProducts([product([
    { id: 'expired', lot: 'VENCIDO', qty: 2, expiry: shiftDate(today, -1) },
    { id: 'later', lot: 'DEPOIS', qty: 4, expiry: shiftDate(today, 2) },
    { id: 'bad-date', lot: 'DATA LEGADA', qty: 1, expiry: '2026-99-99' },
    { id: 'no-date', lot: '', qty: 3, expiry: '' },
  ])]);
  const options = app.movementBatchOptions(app.products()[0], 'saída');
  assert.match(options, /Sem seleção — automático por ordem cadastrada/);
  for (const lot of ['VENCIDO', 'DEPOIS', 'DATA LEGADA', 'Sem identificação']) assert.match(options, new RegExp(lot));
  assert.doesNotMatch(options, /disabled/);
  assert.match(app.movementBatchHint('saída'), /ordem cadastrada.*Validade não restringe/i);
  app.openMovement('p1');
  assert.match(app.element('#modalRoot').innerHTML, /Lote existente \(opcional\)/);
});

test('entrada e ajuste positivo criam lote quando não há seleção, com lote e validade opcionais', () => {
  const { app, alerts } = makeHarness();
  app.setProducts([product([])]);
  app.setMovementForm({ reportValidity() { return true; }, fields: { productId: 'p1', qty: '3', type: 'entrada', batchId: '', newLot: '', expiry: '' } });
  app.saveMovement();
  assert.equal(alerts.length, 0);
  assert.equal(app.products()[0].batches[0].lot, '');
  assert.equal(app.products()[0].batches[0].expiry, '');
  assert.equal(app.products()[0].batches[0].qty, 3);

  app.setMovementForm({ reportValidity() { return true; }, fields: { productId: 'p1', qty: '2', type: 'ajuste', batchId: '', newLot: '', expiry: '' } });
  app.saveMovement();
  assert.equal(alerts.length, 0);
  assert.equal(app.products()[0].batches[0].lot, '');
  assert.equal(app.products()[0].batches[0].expiry, '');
  assert.deepEqual(app.products()[0].batches.map(batch => batch.qty), [3, 2]);
});

test('baixa manual pode usar lote vencido ou validade legada inválida; baixa de ajuste segue array se automática', () => {
  const { app, alerts } = makeHarness();
  app.setProducts([product([
    { id: 'invalid-date', lot: 'LEGADO', qty: 3, expiry: 'not-a-date' },
    { id: 'expired', lot: 'VENCIDO', qty: 2, expiry: '2000-01-01' },
  ])]);
  app.setMovementForm({ reportValidity() { return true; }, fields: { productId: 'p1', qty: '-4', type: 'ajuste', batchId: '' } });
  app.saveMovement();
  assert.equal(alerts.length, 0);
  assert.deepEqual(app.products()[0].batches.map(b => b.qty), [0, 1]);
});

test('baixas por conferência incluem saldo vencido e seguem ordem cadastrada', () => {
  const { app, alerts } = makeHarness();
  app.setProducts([product([
    { id: 'expired', lot: 'VENCIDO', qty: 2, expiry: '2000-01-01' },
    { id: 'later', lot: 'SEM VALIDADE', qty: 3, expiry: '' },
    { id: 'last', lot: 'POSTERIOR', qty: 3, expiry: '2099-01-01' },
  ])]);
  app.setCountInputs([{ dataset: { id: 'p1' }, value: '4' }]);
  app.saveCount();
  assert.equal(alerts.length, 0);
  assert.deepEqual(app.products()[0].batches.map(b => b.qty), [0, 1, 3]);
  assert.equal(app.products()[0].batches.reduce((sum, b) => sum + b.qty, 0), 4);
});

test('baixa negativa de lote selecionado não reduz outro lote silenciosamente', () => {
  const { app, alerts } = makeHarness();
  app.setProducts([product([{ id: 'small', lot: 'PEQUENO', qty: 1, expiry: '' }, { id: 'large', lot: 'MAIOR', qty: 8, expiry: '' }])]);
  const before = JSON.stringify(app.products());
  app.setMovementForm({ reportValidity() { return true; }, fields: { productId: 'p1', qty: '-2', type: 'ajuste', batchId: 'small' } });
  app.saveMovement();
  assert.match(alerts.at(-1), /Saldo insuficiente no lote selecionado/);
  assert.equal(JSON.stringify(app.products()), before);
});

test('interface bloqueia saída e ajuste sobre quantidade textual corrompida sem coerção/concatenação', () => {
  for (const type of ['saída', 'ajuste']) {
    const { app, alerts } = makeHarness();
    const p = product([{ id: 'b1', lot: 'L1', qty: '5', expiry: '' }]);
    app.setProducts([p]);
    app.setMovementForm({ reportValidity() { return true; }, fields: { productId: 'p1', qty: type === 'ajuste' ? '-6' : '1', type, batchId: 'b1' } });
    const before = JSON.stringify(app.products());
    app.saveMovement();
    assert.match(alerts.at(-1), /Quantidade de estoque inválida/);
    assert.equal(JSON.stringify(app.products()), before);
  }
});

test('interface não transforma silenciosamente quantidade textual legada ao salvar produto', () => {
  const { app, alerts } = makeHarness();
  app.setProducts([product([{ id: 'b1', lot: 'L1', qty: '5', expiry: '' }])]);
  const before = JSON.stringify(app.products());
  app.setProductForm({ dataset: { id: 'p1' }, fields: { description: 'Produto de teste', category: '', unit: 'un.', minStock: '0', sku: 'SKU-1', ean: '12345678', clientId: '', location: '', masterEan: '', masterQty: '0', notes: '' }, reportValidity() { return true; }, querySelectorAll() { return []; } });
  app.saveProduct();
  assert.match(alerts.at(-1), /quantidade de estoque inválida já armazenada/);
  assert.equal(JSON.stringify(app.products()), before);
});


test('edição limpa validade legada inválida sem alterar lote/quantidade e ainda rejeita validade inválida preenchida', () => {
  function editLegacyExpiry(expiry) {
    const harness = makeHarness();
    const legacyProduct = product([{ id: 'legacy-batch', lot: 'L-LEGADO', qty: 7, expiry: '2024-02-30', location: 'A-01' }]);
    harness.app.setProducts([legacyProduct]);
    const values = {
      '.batch-lot': { value: 'L-LEGADO', trim() { return this.value.trim(); } },
      '.batch-qty': { value: '7' },
      '.batch-expiry': { value: expiry },
      '.batch-location': { value: 'A-01', trim() { return this.value.trim(); } },
    };
    harness.app.setProductForm({
      dataset: { id: 'p1' },
      fields: { description: 'Produto de teste', category: '', unit: 'un.', minStock: '0', sku: 'SKU-1', ean: '12345678', clientId: '', location: '', masterEan: '', masterQty: '0', notes: '' },
      reportValidity() { return true; },
      querySelectorAll(selector) { return selector === '.batch-line' ? [{ dataset: { batchId: 'legacy-batch' }, querySelector(name) { return values[name]; } }] : []; },
    });
    return harness;
  }

  const cleared = editLegacyExpiry('');
  cleared.app.saveProduct();
  assert.equal(cleared.alerts.length, 0);
  assert.equal(cleared.app.products()[0].id, 'p1');
  assert.equal(cleared.app.products()[0].batches[0].id, 'legacy-batch');
  assert.equal(cleared.app.products()[0].batches[0].qty, 7);
  assert.equal(cleared.app.products()[0].batches[0].expiry, '');
  assert.equal(cleared.app.movements().length, 0);

  const invalid = editLegacyExpiry('2026-02-30');
  const before = JSON.stringify(invalid.app.products());
  invalid.app.saveProduct();
  assert.match(invalid.alerts.at(-1), /Validade inválida/);
  assert.equal(JSON.stringify(invalid.app.products()), before);
});

test('interface recusa validade digitada fora do calendário real', () => {
  const { app, alerts } = makeHarness();
  const line = {
    dataset: { batchId: '' },
    querySelector(selector) {
      const fields = {
        '.batch-lot': { value: 'L1', trim() { return this.value.trim(); } },
        '.batch-qty': { value: '3' },
        '.batch-expiry': { value: '2026-02-30' },
        '.batch-location': { value: '', trim() { return this.value.trim(); } },
      };
      return fields[selector];
    },
  };
  app.setProductForm({
    dataset: { id: '' },
    fields: { description: 'Produto', category: '', unit: 'un.', minStock: '0', sku: '', ean: '', clientId: '', location: '', masterEan: '', masterQty: '0', notes: '' },
    reportValidity() { return true; },
    querySelectorAll(selector) { return selector === '.batch-line' ? [line] : []; },
  });
  app.saveProduct();
  assert.match(alerts.at(-1), /Validade inválida/);
  assert.equal(app.products().length, 0);
});
test('conflito sequencial entre abas bloqueia saveMany sem sobrescrever estoque ou histórico', () => {
  const sharedStorage = new Map();
  const first = makeHarness({ storage: sharedStorage, products: [product([{ id: 'b1', lot: 'L1', qty: 8 }])] });
  const stale = makeHarness({ storage: sharedStorage });
  first.app.setProductForm(productForm('87654321'));
  first.app.saveProduct();
  const afterFirstWrite = sharedStorage.get('lumina_products');
  const historyAfterFirstWrite = sharedStorage.get('lumina_audit');

  stale.app.setProductForm(productForm('98765432'));
  stale.app.saveProduct();

  assert.equal(sharedStorage.get('lumina_products'), afterFirstWrite, 'stale tab must not replace products');
  assert.equal(sharedStorage.get('lumina_audit'), historyAfterFirstWrite, 'stale tab must not replace audit history');
  assert.equal(JSON.parse(afterFirstWrite).length, 2);
  assert.match(stale.alerts[0], /alterados em outra aba|Recarregue.*backup/i);
});

test('Web Locks serializa gravações concorrentes e a segunda aba falha fechada', async () => {
  let tail = Promise.resolve();
  const locks = { request(_name, _options, callback) { const result = tail.then(callback); tail = result.then(() => undefined, () => undefined); return result; } };
  const sharedStorage = new Map();
  const first = makeHarness({ storage: sharedStorage, locks, products: [product([{ id: 'b1', lot: 'L1', qty: 8 }])] });
  const second = makeHarness({ storage: sharedStorage, locks });
  first.app.setProductForm(productForm('87654321'));
  second.app.setProductForm(productForm('98765432'));

  await Promise.all([first.app.saveProduct(), second.app.saveProduct()]);

  assert.equal(JSON.parse(sharedStorage.get('lumina_products')).length, 2, 'only the first operation is committed');
  assert.match(second.alerts[0], /alterados em outra aba|Recarregue.*backup/i);
  assert.equal(JSON.parse(sharedStorage.get('lumina_audit')).length, 1, 'only the first operation adds an audit event');
});

test('baixas sobrepostas em duas abas não duplicam o movimento nem sobrescrevem o histórico', async () => {
  let tail = Promise.resolve();
  const locks = { request(_name, _options, callback) { const result = tail.then(callback); tail = result.then(() => undefined, () => undefined); return result; } };
  const sharedStorage = new Map();
  const seed = [product([{ id: 'b-existing', lot: 'Lote A', qty: 10, expiry: '' }])];
  const first = makeHarness({ storage: sharedStorage, locks, products: seed });
  const second = makeHarness({ storage: sharedStorage, locks });
  const form = () => ({ reportValidity() { return true; }, fields: { productId: 'p1', qty: '6', type: 'saída', batchId: '' } });
  first.app.setMovementForm(form());
  second.app.setMovementForm(form());

  await Promise.all([first.app.saveMovement(), second.app.saveMovement()]);

  const savedProducts = JSON.parse(sharedStorage.get('lumina_products'));
  const savedMovements = JSON.parse(sharedStorage.get('lumina_movements'));
  const savedAudit = JSON.parse(sharedStorage.get('lumina_audit'));
  assert.equal(savedProducts[0].batches[0].qty, 4, 'only one 6-unit allocation commits');
  assert.equal(savedMovements.length, 1, 'the rejected stale operation leaves no movement');
  assert.equal(savedAudit.length, 1, 'the rejected stale operation leaves no audit entry');
  assert.match(second.alerts[0], /alterados em outra aba|Recarregue.*backup/i);
});

test('sem Web Locks nenhuma escrita é tentada', () => {
  const { app, alerts, storage } = makeHarness({ noLocks: true });
  app.setProductForm(productForm('87654321'));
  app.saveProduct();
  assert.equal(app.products().length, 0);
  assert.equal(storage.has('lumina_products'), false);
  assert.match(alerts[0], /não oferece Web Locks/);
});


test('edição não permite baixar nem remover lote com saldo registrado', () => {
  for (const remove of [false, true]) {
    const batches=[{id:'early',lot:'E',qty:3,expiry:'2099-01-01',location:''},{id:'late',lot:'L',qty:4,expiry:'2099-02-01',location:''}];
    const h=makeHarness({products:[product(batches)]});
    const form=productForm('12345678');form.dataset.id='p1';
    form.querySelectorAll=()=>remove?[]:batches.map(b=>({dataset:{batchId:b.id},querySelector(sel){return {value:sel==='.batch-lot'?b.lot:sel==='.batch-qty'?String(b.id==='late'?b.qty-1:b.qty):sel==='.batch-expiry'?b.expiry:''};}}));
    h.app.setProductForm(form); const before=JSON.stringify(h.app.products());h.app.saveProduct();
    assert.equal(JSON.stringify(h.app.products()),before);assert.match(h.alerts.join(' '),/redução de estoque pelo cadastro/);
  }
});
