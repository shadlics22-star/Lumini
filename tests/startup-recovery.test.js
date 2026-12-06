'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const security = require('../backup-security.js');
const source = fs.readFileSync(require.resolve('../script.js'), 'utf8');
const keys = ['products','movements','clients','operators','settings','requests','audit','counts','metadata'];

function seeded(overrides = {}) {
  const values = {
    products: [], movements: [], clients: [], operators: [], settings: {operator:''},
    requests: [], audit: [], counts: [], metadata: {version:3}, ...overrides
  };
  return new Map(keys.map(key => [`lumina_${key}`, JSON.stringify(values[key])]));
}
function runApp(map, {failSnapshotOnce = false} = {}) {
  const reads = new Map(); let failureUsed = false;
  const localStorage = {
    getItem(key) {
      const n = (reads.get(key) || 0) + 1; reads.set(key,n);
      if (failSnapshotOnce && key === 'lumina_metadata' && n === 2 && !failureUsed) {
        failureUsed = true; throw new Error('transient read failure');
      }
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key,value) { map.set(key,String(value)); },
    removeItem(key) { map.delete(key); }
  };
  const elements = {
    '#pageTitle': {textContent:''}, '#app': {innerHTML:''},
    '#sidebar': {classList:{remove(){}}}, '#restoreFile': {addEventListener(){}},
    '#menuToggle': {addEventListener(){}}
  };
  const documentListeners = {};
  const document = {
    querySelector(selector) { return elements[selector] || null; },
    querySelectorAll() { return []; },
    addEventListener(type, handler) { documentListeners[type] = handler; }
  };
  const timers = [];
  const window = {LuminaBackupSecurity:security, addEventListener(){}, alert(){}, confirm(){return true;}};
  const context = {window,document,localStorage,navigator:{},alert(){},confirm(){return true;},
    setTimeout(callback){timers.push(callback);return timers.length;},clearTimeout(){},console,
    URL:{},Blob:function(){},FileReader:function(){},FormData:function(){},Event:function(){},
    Date,Math,JSON,Number,String,Array,Object,Map,Set,RegExp,Promise,Error,parseInt,parseFloat};
  vm.runInNewContext(source, context, {filename:'script.js'});
  return {elements,timers,documentListeners,map,readSnapshot:()=>Object.fromEntries(map)};
}

test('produtos corrompidos com metadata v2 entram em recovery sem rodar migração', () => {
  const map = seeded({products:[null], metadata:{version:2}}), before = Object.fromEntries(map);
  const app = runApp(map);
  assert.equal(app.elements['#pageTitle'].textContent, 'Recuperação de dados');
  assert.deepEqual(Object.fromEntries(map), before);
});

test('produto sem identificação entra em recovery sem migração', () => {
  const map = seeded({products:[{}], metadata:{version:2}}), before = Object.fromEntries(map);
  const app = runApp(map);
  assert.equal(app.elements['#pageTitle'].textContent, 'Recuperação de dados');
  assert.deepEqual(Object.fromEntries(map), before);
});

test('counts=[{}] aciona recovery e mantém o JSON original', () => {
  const map = seeded({counts:[{}]}), before = Object.fromEntries(map);
  const app = runApp(map);
  assert.equal(app.elements['#pageTitle'].textContent, 'Recuperação de dados');
  assert.deepEqual(Object.fromEntries(map), before);
});

test('contagem legada com lista items vazia continua válida e renderizável', () => {
  const map = seeded({counts:[{id:'legacy-count',items:[]}]});
  const app = runApp(map);
  assert.equal(app.elements['#pageTitle'].textContent, 'Dashboard');
  app.documentListeners.click({target:{closest(selector){return selector==='[data-view]'?{dataset:{view:'count'}}:null;}}});
  assert.match(app.elements['#app'].innerHTML, /legacy-count|0<\/td>/);
});

test('snapshot inicial transitório recupera somente se os valores observados não mudaram', () => {
  const map = seeded({products:[{id:'legacy-product',description:'Dados legados'}],metadata:{version:2}});
  const before = Object.fromEntries(map), app = runApp(map,{failSnapshotOnce:true});
  assert.equal(app.elements['#pageTitle'].textContent, 'Recuperação de dados');
  assert.deepEqual(Object.fromEntries(map),before);
  assert.equal(app.timers.length,1);
  app.timers[0]();
  assert.equal(app.elements['#pageTitle'].textContent,'Dashboard');
  assert.deepEqual(Object.fromEntries(map),before,'recovery retry must not migrate or rewrite storage');
});

test('snapshot retry does not adopt values changed after initial reads', () => {
  const map = seeded(), app = runApp(map,{failSnapshotOnce:true});
  map.set('lumina_products','[{}]');
  app.timers[0]();
  assert.equal(app.elements['#pageTitle'].textContent,'Recuperação de dados');
  assert.equal(map.get('lumina_products'),'[{}]');
});
