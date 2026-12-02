'use strict';

// Edições da Hamburgada a partir das datas marcadas no painel.
const test = require('node:test');
const assert = require('node:assert/strict');
const { montarEdicoes, resolverPeriodo, diaDeTexto, sugerirData } = require('../api/_eventos');

function em(iso) { return new Date(iso); }
const AGORA = em('2026-11-30T12:00:00-03:00');

test('sem nenhuma data marcada: tudo cai em "data a definir"', function () {
    const r = montarEdicoes([], AGORA);
    assert.equal(r.atual, 'proxima');
    assert.equal(r.edicoes.length, 1);
    assert.equal(r.edicoes[0].inicio, null);
    assert.equal(r.edicoes[0].fim, null);
    assert.equal(r.edicoes[0].primeira, true);
});

test('primeira data: por padrão conta desde o dia seguinte ao último sábado do mês anterior', function () {
    // O caso do print: Hamburgada em 05/12, marcada em 02/12. Os pedidos
    // desde 29/11 (dia seguinte a 28/11) precisam entrar.
    const r = montarEdicoes([{ id: 1, data: '2026-12-05' }], em('2026-12-02T12:00:00-03:00'));
    const ed = r.edicoes[0];
    assert.equal(ed.inicio_dia, '2026-11-29');
    assert.equal(ed.inicio, '2026-11-29T03:00:00.000Z');
    assert.equal(ed.fim, '2026-12-06T03:00:00.000Z');
    assert.equal(ed.primeira, true);
    assert.equal(ed.dias_para, 3);

    const dez = montarEdicoes([{ id: 1, data: '2026-12-26' }], AGORA).edicoes[0];
    assert.equal(dez.inicio_dia, '2026-11-29');
});

test('primeira data: "contar a partir de" escolhido manda', function () {
    const r = montarEdicoes([{ id: 1, data: '2026-12-05', inicio_contagem: '2026-11-20' }], AGORA);
    assert.equal(r.edicoes[0].inicio_dia, '2026-11-20');
    // Início depois do evento é ignorado (nunca gera janela vazia).
    const ruim = montarEdicoes([{ id: 1, data: '2026-12-05', inicio_contagem: '2026-12-10' }], AGORA);
    assert.ok(ruim.edicoes[0].inicio < ruim.edicoes[0].fim);
});

test('evento no começo do mês ganha pelo menos uma semana de janela', function () {
    // 01/12 é terça; o último sábado de novembro (28/11) fica a 3 dias.
    const ed = montarEdicoes([{ id: 1, data: '2026-12-01' }], AGORA).edicoes[0];
    assert.equal(ed.inicio_dia, '2026-11-01'); // dia seguinte a 31/10
});

test('adiar a data estende a janela; a seguinte começa no dia seguinte à anterior', function () {
    const eventos = [
        { id: 1, data: '2026-11-28' },
        { id: 2, data: '2027-01-04' } // adiada de 26/12
    ];
    const r = montarEdicoes(eventos, AGORA);
    const dez = r.edicoes.find(function (e) { return e.chave === '2'; });
    assert.equal(dez.inicio, '2026-11-29T03:00:00.000Z');
    assert.equal(dez.fim, '2027-01-05T03:00:00.000Z');
    assert.equal(dez.primeira, false);
    assert.equal(r.atual, '2');
    assert.equal(r.edicoes[0].chave, '2', 'mais nova primeiro');
});

test('depois que a data passa, pedidos novos vão para "data a definir" a partir do dia seguinte', function () {
    const r = montarEdicoes([{ id: 1, data: '2026-11-28' }], AGORA);
    assert.equal(r.atual, 'proxima');
    const prox = r.edicoes[0];
    assert.equal(prox.aberta, true);
    assert.equal(prox.inicio, '2026-11-29T03:00:00.000Z');
    assert.equal(prox.fim, null);
    assert.equal(r.edicoes[1].passou, true);
});

test('no próprio dia do evento a edição ainda é a atual, até 23:59 de Brasília', function () {
    const ev = [{ id: 1, data: '2026-12-26' }];
    assert.equal(montarEdicoes(ev, em('2026-12-26T23:59:00-03:00')).atual, '1');
    assert.equal(montarEdicoes(ev, em('2026-12-26T23:59:00-03:00')).edicoes[0].hoje, true);
    assert.equal(montarEdicoes(ev, em('2026-12-27T02:00:00Z')).atual, '1');
    assert.equal(montarEdicoes(ev, em('2026-12-27T00:01:00-03:00')).atual, 'proxima');
});

test('sugestão: último sábado do mês, a pelo menos 15 dias da anterior', function () {
    assert.equal(sugerirData(null, AGORA), '2026-12-26');
    // Anterior em 28/11: 26/12 respeita os 15 dias.
    assert.equal(sugerirData('2026-11-28', AGORA), '2026-12-26');
    // Anterior adiada para 19/12: 26/12 fica a 7 dias → pula para janeiro.
    assert.equal(sugerirData('2026-12-19', em('2026-12-20T10:00:00-03:00')), '2027-01-30');
    // No próprio último sábado do mês, sem anterior, sugere hoje.
    assert.equal(sugerirData(null, em('2026-12-26T09:00:00-03:00')), '2026-12-26');
});

test('período: edição pela chave, outros períodos e valor inválido', function () {
    const info = montarEdicoes([{ id: 7, data: '2026-12-26' }], AGORA);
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
