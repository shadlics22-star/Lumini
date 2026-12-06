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
    navigator: { locks },
    elements,
    queryResults,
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
      normalizeEan, validEan, applyScannedCode,
      saveProduct(...args) { return withStorageLock(() => saveProduct(...args)); },
      saveMovement(...args) { return withStorageLock(() => saveMovement(...args)); },
      saveCount(...args) { return withStorageLock(() => saveCount(...args)); },
      lookup(...args) { return withStorageLock(() => lookup(...args)); },
      auditLookup(...args) { return withStorageLock(() => auditLookup(...args)); },
      withStorageLock,
      openMovement, availableStock, movementRows, dashboard, today,
      allocateByFefo, orderedBatchesByFefo, movementBatchOptions, movementBatchHint,
      setProducts(products) { db.products = products; },
      setMovements(movements) { db.movements = movements; },
      products() { return db.products; },
      setProductForm(form) { document.querySelector = selector => selector === '#productForm' ? form : elements.get(selector) || null; },
      setMovementForm(form) { document.querySelector = selector => selector === '#movementForm' ? form : elements.get(selector) || null; },
      setCountInputs(inputs) { queryResults.set('.count-qty', inputs); },
      setScanTarget(target) { scanTarget = target; },
      element(selector) { return elements.get(selector); },
    };
  })();`);
  vm.runInNewContext(source, context, { filename: sourcePath });
  return { app: context.__test, alerts, storage };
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


test('FEFO obrigatório: saída automática prioriza validade, aceita vence hoje, exclui vencido e deixa sem validade por último', () => {
  const { app, alerts } = makeHarness();
  const today = app.today();
  const batches = [
    { id: 'no-date', lot: 'SEM', qty: 4, expiry: '' },
    { id: 'future', lot: 'FUTURO', qty: 3, expiry: shiftDate(today, 3) },
    { id: 'expired', lot: 'VENCIDO', qty: 9, expiry: shiftDate(today, -1) },
    { id: 'today', lot: 'HOJE', qty: 2, expiry: today },
  ];
  app.setProducts([product(batches)]);
  app.setMovementForm({ reportValidity() { return true; }, fields: { productId: 'p1', qty: '7', type: 'saída', batchId: '' } });
  app.saveMovement();
  assert.equal(alerts.length, 0);
  assert.deepEqual(app.products()[0].batches.map(b => [b.id, b.qty]), [['no-date', 2], ['future', 0], ['expired', 9], ['today', 0]]);
  assert.deepEqual(app.products()[0] && app.products()[0].batches.filter(b => b.qty < 4).map(b => b.lot), ['SEM', 'FUTURO', 'HOJE']);
});

test('FEFO empate é determinístico por identificação do lote, com validade mais próxima primeiro', () => {
  const { app } = makeHarness();
  const date = shiftDate(app.today(), 5);
  const batches = [
    { id: 'z-2', lot: 'Z', qty: 1, expiry: date },
    { id: 'b-2', lot: 'B', qty: 1, expiry: date },
    { id: 'a-2', lot: 'A', qty: 1, expiry: date },
    { id: 'a-1', lot: 'A', qty: 1, expiry: date },
    { id: 'no-date', lot: '0', qty: 1, expiry: '' },
  ];
  assert.deepEqual(Array.from(app.orderedBatchesByFefo(batches, true), b => b.id), ['a-1', 'a-2', 'b-2', 'z-2', 'no-date']);
  assert.deepEqual(Array.from(app.allocateByFefo(batches, 3, true), x => x.batch.id), ['a-1', 'a-2', 'b-2']);
});

test('FEFO manual: bloqueia lote posterior, lote inexistente e quantidade acima do primeiro sem baixa alternativa', () => {
  const today = new Date().toISOString().slice(0, 10);
  const base = [
    { id: 'first', lot: 'PRIMEIRO', qty: 2, expiry: shiftDate(today, 1) },
    { id: 'second', lot: 'SEGUNDO', qty: 8, expiry: shiftDate(today, 8) },
    { id: 'expired', lot: 'VENCIDO', qty: 4, expiry: shiftDate(today, -1) },
  ];
  for (const scenario of [
    { batchId: 'second', qty: '1', expected: /FEFO obrigatório.*PRIMEIRO/ },
    { batchId: 'second', qty: '-1', type: 'ajuste', expected: /FEFO obrigatório.*PRIMEIRO/ },
    { batchId: 'expired', qty: '1', expected: /vencido.*FEFO/i },
    { batchId: 'inexistente', qty: '1', expected: /não pertence ao produto.*nenhuma seleção automática/i },
    { batchId: 'first', qty: '3', expected: /maior que o saldo.*distribuir por FEFO/i },
  ]) {
    const { app, alerts } = makeHarness();
    app.setProducts([product(JSON.parse(JSON.stringify(base)))]);
    const before = JSON.stringify(app.products());
    app.setMovementForm({ reportValidity() { return true; }, fields: { productId: 'p1', qty: scenario.qty, type: scenario.type || 'saída', batchId: scenario.batchId } });
    app.saveMovement();
    assert.match(alerts.at(-1), scenario.expected);
    assert.equal(JSON.stringify(app.products()), before, 'rejected manual selection must leave every batch unchanged');
  }

  const { app, alerts } = makeHarness();
  app.setProducts([product(JSON.parse(JSON.stringify(base)))]);
  app.setMovementForm({ reportValidity() { return true; }, fields: { productId: 'p1', qty: '2', type: 'saída', batchId: 'first' } });
  app.saveMovement();
  assert.equal(alerts.length, 0);
  assert.equal(app.products()[0].batches[0].qty, 0);
  assert.equal(app.products()[0].batches[1].qty, 8);
});

test('FEFO UI explica distribuição automática e só permite selecionar primeiro lote elegível', () => {
  const { app } = makeHarness();
  const today = app.today();
  app.setProducts([product([
    { id: 'expired', lot: 'VENCIDO', qty: 2, expiry: shiftDate(today, -1) },
    { id: 'later', lot: 'DEPOIS', qty: 4, expiry: shiftDate(today, 2) },
    { id: 'bad-date', lot: 'DATA INVÁLIDA', qty: 1, expiry: '2026-99-99' },
    { id: 'first', lot: 'PRIMEIRO', qty: 3, expiry: shiftDate(today, 1) },
  ])]);
  const options = app.movementBatchOptions(app.products()[0], 'saída');
  assert.match(options, /Automático — distribuir por FEFO/);
  assert.match(options, /PRIMEIRO.*primeiro FEFO/);
  assert.match(options, /disabled>DEPOIS.*bloqueado pela ordem FEFO/);
  assert.match(options, /disabled>VENCIDO.*bloqueado: vencido/);
  assert.match(options, /disabled>DATA INVÁLIDA.*bloqueado: validade inválida/);
  assert.match(app.movementBatchHint('saída'), /quantidade precisa caber nele.*vencidos não podem sair/i);
  app.openMovement('p1');
  assert.match(app.element('#modalRoot').innerHTML, /saídas.*FEFO é obrigatório/i);
});

test('entrada e ajuste mantêm comportamento por lote selecionado', () => {
  const { app, alerts } = makeHarness();
  app.setProducts([product([{ id: 'batch', lot: 'L1', qty: 3, expiry: '' }])]);
  app.setMovementForm({ reportValidity() { return true; }, fields: { productId: 'p1', qty: '2', type: 'entrada', batchId: 'batch' } });
  app.saveMovement();
  assert.equal(alerts.length, 0);
  assert.equal(app.products()[0].batches[0].qty, 5);

  app.setMovementForm({ reportValidity() { return true; }, fields: { productId: 'p1', qty: '-1', type: 'ajuste', batchId: 'batch' } });
  app.saveMovement();
  assert.equal(alerts.length, 0);
  assert.equal(app.products()[0].batches[0].qty, 4);
});


test('baixas por conferência seguem FEFO, excluem vencidos e bloqueiam se só houver saldo vencido', () => {
  const { app, alerts } = makeHarness();
  const today = app.today();
  app.setProducts([product([
    { id: 'expired', lot: 'VENCIDO', qty: 2, expiry: shiftDate(today, -1) },
    { id: 'later', lot: 'DEPOIS', qty: 3, expiry: shiftDate(today, 5) },
    { id: 'first', lot: 'PRIMEIRO', qty: 1, expiry: shiftDate(today, 1) },
    { id: 'no-date', lot: 'SEM VALIDADE', qty: 2, expiry: '' },
  ])]);
  app.setCountInputs([{ dataset: { id: 'p1' }, value: '4' }]);
  app.saveCount();
  assert.equal(alerts.length, 0);
  assert.deepEqual(app.products()[0].batches.map(b => [b.id, b.qty]), [['expired', 2], ['later', 0], ['first', 0], ['no-date', 2]]);

  const blocked = makeHarness();
  blocked.app.setProducts([product([{ id: 'expired', lot: 'VENCIDO', qty: 3, expiry: shiftDate(today, -1) }])]);
  blocked.app.setCountInputs([{ dataset: { id: 'p1' }, value: '2' }]);
  const before = JSON.stringify(blocked.app.products());
  blocked.app.saveCount();
  assert.match(blocked.alerts.at(-1), /FEFO.*disponível.*sem vencidos/i);
  assert.equal(JSON.stringify(blocked.app.products()), before);
});
test('interface bloqueia saída em validade legada inválida sem alterar lote', () => {
  const { app, alerts } = makeHarness();
  const p = product([{ id: 'b1', lot: 'L1', qty: 5, expiry: 'not-a-date' }]);
  app.setProducts([p]);
  app.setMovementForm({ reportValidity() { return true; }, fields: { productId: 'p1', qty: '1', type: 'saída', batchId: '' } });
  app.saveMovement();
  assert.match(alerts.at(-1), /Validade inválida armazenada/);
  assert.equal(app.products()[0].batches[0].qty, 5);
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

test('operações FEFO sobrepostas em duas abas não duplicam a baixa nem sobrescrevem o histórico', async () => {
  let tail = Promise.resolve();
  const locks = { request(_name, _options, callback) { const result = tail.then(callback); tail = result.then(() => undefined, () => undefined); return result; } };
  const sharedStorage = new Map();
  const seed = [product([{ id: 'b-fefo', lot: 'Lote A', qty: 10, expiry: '' }])];
  const first = makeHarness({ storage: sharedStorage, locks, products: seed });
  const second = makeHarness({ storage: sharedStorage, locks });
  const form = () => ({ reportValidity() { return true; }, fields: { productId: 'p1', qty: '6', type: 'saída', batchId: '' } });
  first.app.setMovementForm(form());
  second.app.setMovementForm(form());

  await Promise.all([first.app.saveMovement(), second.app.saveMovement()]);

  const savedProducts = JSON.parse(sharedStorage.get('lumina_products'));
  const savedMovements = JSON.parse(sharedStorage.get('lumina_movements'));
  const savedAudit = JSON.parse(sharedStorage.get('lumina_audit'));
  assert.equal(savedProducts[0].batches[0].qty, 4, 'only one 6-unit FEFO allocation commits');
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


test('edição não permite baixar nem remover lote com saldo fora do FEFO', () => {
  for (const remove of [false, true]) {
    const batches=[{id:'early',lot:'E',qty:3,expiry:'2099-01-01',location:''},{id:'late',lot:'L',qty:4,expiry:'2099-02-01',location:''}];
    const h=makeHarness({products:[product(batches)]});
    const form=productForm('12345678');form.dataset.id='p1';
    form.querySelectorAll=()=>remove?[]:batches.map(b=>({dataset:{batchId:b.id},querySelector(sel){return {value:sel==='.batch-lot'?b.lot:sel==='.batch-qty'?String(b.id==='late'?b.qty-1:b.qty):sel==='.batch-expiry'?b.expiry:''};}}));
    h.app.setProductForm(form); const before=JSON.stringify(h.app.products());h.app.saveProduct();
    assert.equal(JSON.stringify(h.app.products()),before);assert.match(h.alerts.join(' '),/redução de estoque pelo cadastro/);
  }
});
