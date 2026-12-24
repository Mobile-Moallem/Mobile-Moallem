import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const context={};context.globalThis=context;
runInNewContext(readFileSync(new URL('../dist/client/coptic-english.js',import.meta.url),'utf8'),context);
const line=text=>context.CopticEnglish.line(text).join(' ');

test('Coptic English sounds out library Coptic (ASCII font letters) the way the church reads it',()=>{
  assert.equal(line('Kurie `ele`ycon.'),'Kirie eleison');
  assert.equal(line('Tenouwst `mviwt nem `psyri@'),'Tenouosht emfiot nem epshiri');
  assert.equal(line('<ere ]par;enoc@'),'Shere tiparthenos');
  assert.equal(line('niaggeloc'),'niangelos');
  assert.equal(line('piar,yaggeloc'),'piarkhiangelos');
});
test('Coptic English reads holy names and numbers written with a line over them',()=>{
  assert.equal(line('p=i=p=na =e=;=u'),'pi-pnevma ethowab');
  assert.equal(line('pen=c=w=r ny=e=;=u `m=p=o=c'),'pen-Sotir ni-ethowab em-Epshois');
  assert.equal(line('pi=g= pi=kd='),'pi-3 pi-24');
});
test('Coptic English reads Unicode Coptic too, one word for each Coptic word',()=>{
  assert.equal(line('Ⲭⲉⲣⲉ ⲛⲉ Ⲙⲁⲣⲓⲁ ϯⲁⲅⲁⲑⲏ'),'Shere ne Maria tiagathi');
  assert.equal(context.CopticEnglish.line('ⲁ ⲃ ⲅ').length,3);
});
