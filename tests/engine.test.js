'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/engine.js');

const DELIVERY_BEFORE = [
  'pedido;cliente;status;valor;data',
  '101; ana souza ;pago;R$ 45,90;02/01/2027',
  '102;BRUNO LIMA;cancelado;R$ 30,00;02/01/2027',
  '103;carla mendes;pago;R$ 62,50;03/01/2027',
  '103;carla mendes;pago;R$ 62,50;03/01/2027'
].join('\n');

const DELIVERY_AFTER = [
  'pedido,cliente,status,valor,data',
  '101,ANA SOUZA,PAGO,45.9,2027-01-02',
  '103,CARLA MENDES,PAGO,62.5,2027-01-03'
].join('\n');
// No CSV, 45.9 chega como texto; o alvo numérico vem via JSON nos testes de pipeline.
const DELIVERY_AFTER_JSON = JSON.stringify([
  { pedido: '101', cliente: 'ANA SOUZA', status: 'PAGO', valor: 45.9, data: '2027-01-02' },
  { pedido: '103', cliente: 'CARLA MENDES', status: 'PAGO', valor: 62.5, data: '2027-01-03' }
]);

test('parser CSV com ponto e vírgula, aspas e JSON', () => {
  const csv = E.parseInput('nome;obs\n"Ana; Maria";"disse ""oi"""', 'antes');
  assert.equal(csv.rows[0].nome, 'Ana; Maria');
  assert.equal(csv.rows[0].obs, 'disse "oi"');
  const json = E.parseInput('[{"a":1},{"a":2,"b":true}]', 'depois');
  assert.deepEqual(json.columns, ['a', 'b']);
  assert.equal(json.rows[0].b, null);
});

test('entrada inválida é rejeitada com erro claro', () => {
  assert.throws(() => E.parseInput('', 'antes'), /vazia/);
  assert.throws(() => E.parseInput('[{"a":1}', 'antes'), /JSON inválido/);
  assert.throws(() => E.parseInput('a;b\n1', 'antes'), /campos/);
  assert.throws(() => E.parseInput('a;a\n1;2', 'antes'), /duplicada/);
  assert.throws(() => E.parseInput('[{"a":{"x":1}}]', 'antes'), /aninhado/);
});

test('reconstrução simples: renomear coluna', () => {
  const before = E.parseInput('cliente_nome,total\nAna,10\nBruno,20', 'antes');
  const after = E.parseInput('cliente,total\nAna,10\nBruno,20', 'depois');
  const r = E.reconstruct(before, after);
  assert.equal(r.status, 'found');
  assert.equal(r.solutions[0].ops.length, 1);
  assert.equal(r.solutions[0].ops[0].type, 'renameColumn');
  assert.equal(E.verify(before, after, r.solutions[0].ops).exact, true);
});

test('pipeline de várias etapas: delivery com filtro, dedupe e conversões', () => {
  const before = E.parseInput(DELIVERY_BEFORE, 'antes');
  const after = E.parseInput(DELIVERY_AFTER_JSON, 'depois');
  const r = E.reconstruct(before, after);
  assert.ok(r.solutions.length >= 1, 'deveria encontrar ao menos uma sequência');
  const best = r.solutions[0];
  assert.ok(best.ops.length >= 5, 'pipeline deveria ter várias etapas: ' + best.ops.map(E.describeOp).join(' | '));
  const v = E.verify(before, after, best.ops);
  assert.equal(v.exact, true);
  assert.deepEqual(v.diffs, []);
});

test('ambiguidade: normalizar texto e mapear valores são alternativas', () => {
  const before = E.parseInput('pedido,status\n1,pago\n2,pendente', 'antes');
  const after = E.parseInput('pedido,status\n1,PAGO\n2,PENDENTE', 'depois');
  const r = E.reconstruct(before, after);
  assert.equal(r.status, 'ambiguous');
  assert.ok(r.solutions.length >= 2);
  const types = r.solutions.map(s => s.ops.map(o => o.type).join(','));
  assert.ok(types.some(t => t.includes('normalizeText')), types.join(' / '));
  assert.ok(types.some(t => t.includes('mapValues')), types.join(' / '));
  r.solutions.forEach(s => assert.equal(E.verify(before, after, s.ops).exact, true));
});

test('impossível dentro da biblioteca: valores inventados', () => {
  const before = E.parseInput('pedido,cliente\n1,Ana\n2,Bruno', 'antes');
  const after = E.parseInput('pedido,cliente\n1,Zeca\n2,Maria', 'depois');
  // Mapeamento consistente existe (Ana->Zeca), então usa alvo inconsistente:
  const after2 = E.parseInput('pedido,cliente\n1,Ana\n1,Bruno\n1,Ana', 'depois');
  const r = E.reconstruct(before, after2);
  assert.equal(r.status, 'impossible');
  assert.equal(r.solutions.length, 0);
  void after;
});

test('arquivos idênticos: nenhuma operação necessária', () => {
  const t = E.parseInput(DELIVERY_AFTER, 'antes');
  const r = E.reconstruct(t, E.parseInput(DELIVERY_AFTER, 'depois'));
  assert.equal(r.status, 'identical');
  assert.deepEqual(r.solutions[0].ops, []);
});

test('limite de busca é respeitado e declarado', () => {
  const before = E.parseInput(DELIVERY_BEFORE, 'antes');
  const after = E.parseInput(DELIVERY_AFTER_JSON, 'depois');
  const r = E.reconstruct(before, after, { maxNodes: 1, maxSteps: 1 });
  assert.ok(['limit', 'impossible'].includes(r.status));
  assert.equal(r.limits.maxNodes, 1);
  assert.equal(r.limits.maxSteps, 1);
});

test('coluna derivada: total com taxa e concatenação', () => {
  const before = E.parseInput('produto,preco\nPizza,50\nSuco,10', 'antes');
  const after = E.parseInput(JSON.stringify([
    { produto: 'Pizza', preco: '50', preco_com_taxa: 55 },
    { produto: 'Suco', preco: '10', preco_com_taxa: 11 }
  ]), 'depois');
  const r = E.reconstruct(before, after);
  assert.ok(r.solutions.length >= 1);
  assert.equal(E.verify(before, after, r.solutions[0].ops).exact, true);
  assert.ok(r.solutions[0].ops.some(o => o.type === 'addDerivedColumn'));
});

test('ordenação e remoção de coluna extra', () => {
  const before = E.parseInput('pedido,total,obs\n2,30,x\n1,10,y\n3,20,z', 'antes');
  const after = E.parseInput('pedido,total\n1,10\n3,20\n2,30', 'depois');
  const r = E.reconstruct(before, after);
  assert.ok(r.solutions.length >= 1);
  assert.equal(E.verify(before, after, r.solutions[0].ops).exact, true);
});

test('hash muda quando o estado muda e é estável para o mesmo estado', () => {
  const a = E.parseInput('x\n1', 'antes');
  const b = E.parseInput('x\n1', 'depois');
  const c = E.parseInput('x\n2', 'depois');
  assert.equal(E.tableHash(a), E.tableHash(b));
  assert.notEqual(E.tableHash(a), E.tableHash(c));
});

test('diff aponta célula divergente na verificação', () => {
  const before = E.parseInput('a,b\n1,2', 'antes');
  const after = E.parseInput('a,b\n1,3', 'depois');
  const v = E.verify(before, after, []);
  assert.equal(v.exact, false);
  assert.equal(v.diffs.length, 1);
  assert.equal(v.diffs[0].column, 'b');
});
