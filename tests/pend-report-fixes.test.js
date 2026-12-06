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
      removeItem(key) { if (options.failRemove === key) throw new Error('simulated failure'); storage.delete(key); },
    },
    FormData: TestFormData,
    Blob: class TestBlob { constructor(parts) { this.parts=parts; } },
    URL: { createObjectURL(blob) { return blob; }, revokeObjectURL() {} },
    setTimeout() {},
    alert(message) { alerts.push(String(message)); },
    confirm() { return true; },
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
      withStorageLock, action,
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
test('CSV neutraliza prefixos de fórmula com espaços/controles sem modificar números negativos', () => {
  const { app } = makeHarness();
  for (const value of ['=1+1', '+SUM(A1:A2)', '-cmd', '@SUM(A1)', ' \t\r=1+1', '\u00a0@SUM(A1)', '\u0001+1']) {
    assert.match(app.csvCell(value), /^"'/, `deve proteger ${JSON.stringify(value)}`);
  }
  assert.equal(app.csvCell(-12), '"-12"');
  assert.equal(app.csvCell('texto normal'), '"texto normal"');
  assert.equal(app.csvCell('a"b'), '"a""b"');
});

test('exportações CSV bloqueiam snapshot desatualizado em ambas as rotas', () => {
  const storage = new Map();
  const stale = makeHarness({ storage });
  const writer = makeHarness({ storage });
  writer.app.setProductForm(productForm('87654321'));
  writer.app.saveProduct();
  stale.app.withStorageLock(() => stale.app.exportInventory());
  stale.app.withStorageLock(() => stale.app.exportMovements());
  assert.equal(stale.downloads.length, 0);
  assert.equal(stale.alerts.filter(a => /alterados em outra aba/.test(a)).length, 1);
});

test('soma de lotes acima do limite bloqueia criação, movimento, contagem e backup', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const create = makeHarness();
  const form = productForm('12345678');
  const rows = [{id:'b1',lot:'L1',qty:String(max),expiry:'',location:''},{id:'b2',lot:'L2',qty:'1',expiry:'',location:''}];
  form.querySelectorAll = selector => selector === '.batch-line' ? rows.map(b => ({dataset:{batchId:b.id},querySelector(name){return {value:({'.batch-lot':b.lot,'.batch-qty':b.qty,'.batch-expiry':b.expiry,'.batch-location':b.location})[name],trim(){return this.value.trim()}}}})) : [];
  create.app.setProductForm(form); create.app.saveProduct();
  assert.equal(create.app.products().length, 0); assert.match(create.alerts.at(-1), /soma.*limite/i);

  const bad = product([{id:'b1',lot:'L1',qty:max},{id:'b2',lot:'L2',qty:1}]);
  const move = makeHarness({products:[bad]});
  move.app.setMovementForm({fields:{productId:'p1',qty:'1',type:'entrada',batchId:'',scannedEan:'',newLot:'L3',expiry:'',operator:'',note:''},reportValidity(){return true;}});
  const before = JSON.stringify(move.app.products()); move.app.saveMovement();
  assert.equal(JSON.stringify(move.app.products()), before); assert.match(move.alerts.at(-1), /soma.*limite/i);
  move.app.setCountInputs([{dataset:{id:'p1'},value:'1'}]); move.app.saveCount();
  assert.match(move.alerts.at(-1), /Saldo inválido|limite seguro/i);
  move.app.exportBackup(); assert.equal(move.downloads.length,0);
});

test('alteração real de validade cria auditoria identificada, sem movimento nem FEFO; validade vazia segue opcional', () => {
  const batch = {id:'batch-42',lot:'L42',qty:7,expiry:'2025-01-01',location:'A-01'};
  const h = makeHarness({products:[product([batch])]});
  const form = productForm('12345678'); form.dataset.id='p1';
  const values={'.batch-lot':'L42','.batch-qty':'7','.batch-expiry':'2026-02-02','.batch-location':'A-01'};
  form.querySelectorAll=selector=>selector==='.batch-line'?[{dataset:{batchId:'batch-42'},querySelector(name){const value=values[name];return {value,trim(){return this.value.trim()}}}}]:[];
  h.app.setProductForm(form); h.app.saveProduct();
  const event=h.app.audit().find(e=>e.action==='Validade de lote alterada');
  assert.ok(event); assert.match(event.detail,/ID p1.*L42.*batch-42.*2025-01-01.*2026-02-02/); assert.equal(h.app.movements().length,0);
  const count=h.app.audit().filter(e=>e.action==='Validade de lote alterada').length;
  const blank=makeHarness({products:[product([{...batch,expiry:''}])]});
  const blankForm=productForm('12345678');blankForm.dataset.id='p1';blankForm.querySelectorAll=()=>[{dataset:{batchId:'batch-42'},querySelector(name){const value=({'.batch-lot':'L42','.batch-qty':'7','.batch-expiry':'','.batch-location':'A-01'})[name];return {value,trim(){return this.value.trim()}}}}];
  blank.app.setProductForm(blankForm);blank.app.saveProduct();assert.equal(blank.app.products()[0].batches[0].expiry,'');
  assert.equal(h.app.audit().filter(e=>e.action==='Validade de lote alterada').length,count);
});


test('edição bloqueia somar lotes acima do limite sem remover ou alterar estoque', () => {
  const max=Number.MAX_SAFE_INTEGER;
  const h=makeHarness({products:[product([{id:'b1',lot:'L1',qty:max},{id:'b2',lot:'L2',qty:0}])]});
  const form=productForm('12345678');form.dataset.id='p1';
  const rows=[{id:'b1',lot:'L1',qty:String(max)},{id:'b2',lot:'L2',qty:'1'}];
  form.querySelectorAll=selector=>selector==='.batch-line'?rows.map(b=>({dataset:{batchId:b.id},querySelector(name){const value=({'.batch-lot':b.lot,'.batch-qty':b.qty,'.batch-expiry':'','.batch-location':''})[name];return {value,trim(){return this.value.trim()}}}})):[];
  const before=JSON.stringify(h.app.products());h.app.setProductForm(form);h.app.saveProduct();
  assert.equal(JSON.stringify(h.app.products()),before);assert.match(h.alerts.at(-1),/soma.*limite/i);
});

test('dashboard falha visualmente se total do produto é inválido e não conta estoque baixo como zero', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const h = makeHarness({ products: [product([{ id: 'b1', lot: 'L1', qty: max }, { id: 'b2', lot: 'L2', qty: 1 }])] });
  const markup = h.app.dashboard();
  assert.match(markup, /class="notice warning" role="alert"/);
  assert.match(markup, /Não foi possível calcular o total de estoque com segurança/);
  assert.match(markup, /Unidades em estoque<span[\s\S]*?<div class="metric-value">⚠ limite<\/div><div class="metric-foot">Total indisponível · ver aviso/);
  assert.match(markup, /Estoque baixo<span[\s\S]*?<div class="metric-value">⚠ limite<\/div><div class="metric-foot">Total indisponível · ver aviso/);
});

test('dashboard detecta overflow ao somar totais individualmente válidos entre produtos', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const first = product([{ id: 'b1', qty: max }]);
  const second = { ...product([{ id: 'b2', qty: 1 }]), id: 'p2', description: 'Outro produto' };
  const markup = makeHarness({ products: [first, second] }).app.dashboard();
  assert.match(markup, /class="notice warning" role="alert"/);
  assert.match(markup, /Unidades em estoque<span[\s\S]*?<div class="metric-value">⚠ limite<\/div><div class="metric-foot">Total indisponível · ver aviso/);
  assert.doesNotMatch(markup, /Saldo de todos os lotes/);
});

test('remoção de lote zerado mantém ID, nome e validade anterior na auditoria persistida', () => {
  const old = product([{ id: 'batch-zero-42', lot: 'LOTE-Z42', qty: 0, expiry: '2025-03-14', location: 'A-01' }]);
  old.description = 'Produto com lote zerado';
  const h = makeHarness({ products: [old] });
  const form = productForm('12345678');
  form.dataset.id = 'p1';
  form.fields.description = old.description;
  form.querySelectorAll = () => [];
  h.app.setProductForm(form);
  h.app.saveProduct();
  const event = h.app.audit().find(entry => entry.action === 'Lote zerado removido');
  assert.ok(event);
  assert.match(event.detail, /Produto com lote zerado \(ID p1\).*LOTE-Z42 \(ID batch-zero-42\).*validade anterior: 2025-03-14/);
  assert.ok(event.id && event.at);
  assert.equal(h.app.products()[0].batches.length, 0);
  assert.equal(h.app.movements().length, 0, 'remoção de saldo zero não cria movimento fictício');
  const persistedAudit = JSON.parse(h.storage.get('lumina_audit'));
  assert.ok(persistedAudit.some(entry => entry.id === event.id), 'evento deve estar salvo junto com o produto atualizado');
});

test('CSV é bloqueado sem Web Locks, pois snapshot não protege contra corrida de leitura', () => {
  const h = makeHarness({ noLocks: true, products: [product([{ id: 'b1', qty: 3 }])] });
  h.app.exportInventory();
  h.app.exportMovements();
  assert.equal(h.downloads.length, 0);
  assert.match(h.alerts[0], /CSV não exportado.*Web Locks/);
});


test('limpeza pela interface reverte remoções quando uma chave falha', () => {
  const storage = new Map([['lumina_products', JSON.stringify([product([])])], ['lumina_movements', '[]']]);
  const before = Object.fromEntries(storage);
  const {app,alerts} = makeHarness({storage, failRemove:'lumina_movements'});
  app.action({dataset:{action:'clear-data'}});
  assert.deepEqual(Object.fromEntries(storage),before);
  assert.match(alerts.join(' '), /reversão automática/);
});
