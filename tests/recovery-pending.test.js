'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {removeKeysSafely,commitBackup}=require('../backup-security.js');
const keys=['products','movements','settings'];
function base(){return new Map([['products','[1]'],['movements','[]'],['settings','{"operator":"Ana"}']]);}
function storage(map,overrides={}){return {getItem:key=>map.has(key)?map.get(key):null,setItem(key,value){map.set(key,String(value));},removeItem(key){map.delete(key);},...overrides};}
test('remoção parcial falha e restaura todos os valores originais',()=>{
 const map=base(),before=new Map(map),st=storage(map,{removeItem(key){if(key==='movements')throw new Error('remove bloqueado');map.delete(key);}});
 const result=removeKeysSafely(keys,st,keys);
 assert.equal(result.ok,false);assert.equal(result.rollbackComplete,true);assert.deepEqual(map,before);assert.deepEqual(result.changed,['products']);
});
test('falha após removeItem mutar é detectada e revertida',()=>{
 const map=base(),before=new Map(map);let once=true;
 const st=storage(map,{removeItem(key){map.delete(key);if(key==='movements'&&once){once=false;throw new Error('falha após remoção');}}});
 const result=removeKeysSafely(keys,st,keys);
 assert.equal(result.ok,false);assert.equal(result.rollbackComplete,true);assert.deepEqual(map,before);
});
test('rollback incompleto não sobrescreve alteração externa e é sinalizado',()=>{
 const map=base();const st=storage(map,{removeItem(key){map.delete(key);if(key==='movements'){map.set('settings','externo');throw new Error('falha injetada');}},setItem(key,value){if(key==='products')throw new Error('rollback sem quota');map.set(key,String(value));}});
 const result=removeKeysSafely(keys,st,keys);
 assert.equal(result.ok,false);assert.equal(result.rollbackComplete,false);assert.equal(map.get('settings'),'externo');assert.equal(result.error.message,'falha injetada');
});
test('restauração de backup preserva a alteração externa e avisa rollback incompleto',()=>{
 const map=base(),defaults={products:[],movements:[],clients:[],operators:[],settings:{operator:''},requests:[],audit:[],counts:[],metadata:{version:3}},backup={app:'Lumina Smart Storage',version:1,exportedAt:'2026-12-05T12:00:00.000Z',products:[],movements:[],clients:[],operators:[],settings:{operator:''},requests:[],audit:[],counts:[],metadata:{version:3}};
 const full=['products','movements','clients','operators','settings','requests','audit','counts','metadata'];for(const key of full)if(!map.has(key))map.set(key,null);
 const st=storage(map,{setItem(key,value){if(key==='movements'){map.set('products','external');throw new Error('failure');}map.set(key,String(value));}});
 assert.throws(()=>commitBackup(backup,full,defaults,3,st),/recuperação automática.*falhou/);assert.equal(map.get('products'),'external');
});

test('falha injetada no setItem de rollback mantém o restante e avisa recuperação incompleta',()=>{
 const map=base();const st=storage(map,{removeItem(key){if(key==='movements')throw new Error('remove falhou');map.delete(key);},setItem(key,value){if(key==='products')throw new Error('rollback sem quota');map.set(key,String(value));}});
 const result=removeKeysSafely(keys,st,keys);
 assert.equal(result.ok,false);assert.equal(result.rollbackComplete,false);assert.equal(map.has('products'),false);assert.equal(map.get('movements'),'[]');assert.match(result.error.message,/remove falhou/);
});
