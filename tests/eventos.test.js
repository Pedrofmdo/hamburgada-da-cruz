'use strict';

// Edições da Hamburgada a partir das datas marcadas no painel.
const test = require('node:test');
const assert = require('node:assert/strict');
const { montarEdicoes, resolverPeriodo, diaDeTexto } = require('../api/_eventos');

function em(iso) { return new Date(iso); }
const AGORA = em('2026-11-30T12:00:00-03:00');

test('sem nenhuma data marcada: tudo cai em "data a definir"', function () {
    const r = montarEdicoes([], AGORA);
    assert.equal(r.atual, 'proxima');
    assert.equal(r.edicoes.length, 1);
    assert.equal(r.edicoes[0].inicio, null);
    assert.equal(r.edicoes[0].fim, null);
});

test('primeira data conta a partir do dia do cadastro até o fim do dia do evento', function () {
    const r = montarEdicoes([{ id: 1, data: '2026-12-26', criado_em: '2026-11-30T15:00:00Z' }], AGORA);
    assert.equal(r.atual, '1');
    const ed = r.edicoes[0];
    assert.equal(ed.inicio, '2026-11-30T03:00:00.000Z'); // 30/11 00:00 em Brasília
    assert.equal(ed.fim, '2026-12-27T03:00:00.000Z');    // 26/12 23:59:59 em Brasília
    assert.equal(ed.rotulo, 'Hamburgada de sáb 26/12/2026');
    assert.equal(ed.dias_para, 26);
    assert.equal(r.edicoes.length, 1, 'sem "data a definir" enquanto há data futura');
});

test('adiar a data estende a janela; a próxima começa no dia seguinte', function () {
    const eventos = [
        { id: 1, data: '2026-11-28', criado_em: '2026-11-01T12:00:00Z' },
        { id: 2, data: '2027-01-04', criado_em: '2026-11-29T12:00:00Z' } // adiada de 26/12
    ];
    const r = montarEdicoes(eventos, AGORA);
    const dez = r.edicoes.find(function (e) { return e.chave === '2'; });
    assert.equal(dez.inicio, '2026-11-29T03:00:00.000Z');
    assert.equal(dez.fim, '2027-01-05T03:00:00.000Z');
    assert.equal(r.atual, '2');
    assert.equal(r.edicoes[0].chave, '2', 'mais nova primeiro');
});

test('depois que a data passa, pedidos novos vão para "data a definir" a partir do dia seguinte', function () {
    const r = montarEdicoes([{ id: 1, data: '2026-11-28', criado_em: '2026-11-01T12:00:00Z' }], AGORA);
    assert.equal(r.atual, 'proxima');
    const prox = r.edicoes[0];
    assert.equal(prox.aberta, true);
    assert.equal(prox.inicio, '2026-11-29T03:00:00.000Z');
    assert.equal(prox.fim, null);
    assert.equal(r.edicoes[1].passou, true);
});

test('no próprio dia do evento a edição ainda é a atual, até 23:59 de Brasília', function () {
    const ev = [{ id: 1, data: '2026-12-26', criado_em: '2026-11-01T12:00:00Z' }];
    assert.equal(montarEdicoes(ev, em('2026-12-26T23:59:00-03:00')).atual, '1');
    assert.equal(montarEdicoes(ev, em('2026-12-26T23:59:00-03:00')).edicoes[0].hoje, true);
    // 02:00 UTC do dia 27 ainda é dia 26 em Brasília.
    assert.equal(montarEdicoes(ev, em('2026-12-27T02:00:00Z')).atual, '1');
    assert.equal(montarEdicoes(ev, em('2026-12-27T00:01:00-03:00')).atual, 'proxima');
});

test('primeira data cadastrada depois do evento não gera janela vazia', function () {
    const r = montarEdicoes([{ id: 1, data: '2026-11-28', criado_em: '2026-11-30T12:00:00Z' }], AGORA);
    const ed = r.edicoes.find(function (e) { return e.chave === '1'; });
    assert.ok(ed.inicio < ed.fim);
});

test('período: edição pela chave, outros períodos e valor inválido', function () {
    const info = montarEdicoes([{ id: 7, data: '2026-12-26', criado_em: '2026-11-30T15:00:00Z' }], AGORA);
    assert.equal(resolverPeriodo('ed:7', info, AGORA).periodo, 'ed:7');
    assert.equal(resolverPeriodo('ed:999', info, AGORA).periodo, 'ed:7', 'chave inexistente cai na atual');
    assert.equal(resolverPeriodo("'; DROP", info, AGORA).periodo, 'ed:7');
    assert.equal(resolverPeriodo('all', info, AGORA).inicio, null);
    const hoje = resolverPeriodo('today', info, AGORA);
    assert.equal(hoje.inicio, '2026-11-30T03:00:00.000Z');
    assert.equal(hoje.fim, '2026-12-01T03:00:00.000Z');
});

test('datas inválidas são recusadas', function () {
    ['2026-02-30', '2026-13-01', '26/12/2026', '2026-12-26T00:00', '', null].forEach(function (d) {
        assert.equal(diaDeTexto(d), null, String(d));
    });
    assert.ok(diaDeTexto('2028-02-29'), 'ano bissexto');
});
