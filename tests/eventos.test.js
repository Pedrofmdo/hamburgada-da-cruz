'use strict';

// Datas das edições (último sábado do mês, horário de Brasília).
const test = require('node:test');
const assert = require('node:assert/strict');
const ev = require('../api/_eventos');

function em(iso) { return new Date(iso); }

test('último sábado de cada mês', function () {
    const casos = {
        '2026-02': 28, '2026-05': 30, '2026-10': 31, '2026-11': 28, '2026-12': 26, '2027-01': 30
    };
    Object.keys(casos).forEach(function (chave) {
        assert.equal(ev.janelaDaEdicao(chave).dia.getUTCDate(), casos[chave], chave);
        assert.equal(ev.janelaDaEdicao(chave).dia.getUTCDay(), 6, chave + ' é sábado');
    });
});

test('edição atual vira no dia seguinte ao evento, no horário de Brasília', function () {
    assert.equal(ev.edicaoAtual(em('2026-11-28T23:59:00-03:00')), '2026-11', 'noite do evento');
    // 02:30 UTC do dia 29 ainda é dia 28 em Brasília.
    assert.equal(ev.edicaoAtual(em('2026-11-29T02:30:00Z')), '2026-11');
    assert.equal(ev.edicaoAtual(em('2026-11-29T00:01:00-03:00')), '2026-12', 'madrugada seguinte');
    assert.equal(ev.edicaoAtual(em('2026-12-27T10:00:00-03:00')), '2027-01', 'virada de ano');
});

test('janela da edição vai do dia seguinte ao evento anterior até o fim do evento', function () {
    const j = ev.janelaDaEdicao('2026-11');
    assert.equal(j.inicio.toISOString(), '2026-11-01T03:00:00.000Z'); // 01/11 00:00 BRT (31/10 foi sábado)
    assert.equal(j.fim.toISOString(), '2026-11-29T03:00:00.000Z');    // 29/11 00:00 BRT
    const jan = ev.janelaDaEdicao('2027-01');
    assert.equal(jan.inicio.toISOString(), '2026-12-27T03:00:00.000Z');
});

test('rótulo e lista de edições', function () {
    assert.equal(ev.rotuloDaEdicao('2026-12'), 'Dezembro/2026 · sáb 26/12');
    const lista = ev.listarEdicoes(em('2026-11-30T12:00:00-03:00'), 2);
    assert.deepEqual(lista.map(function (e) { return e.chave; }), ['2026-12', '2026-11', '2026-10']);
    assert.equal(lista[0].atual, true);
});

test('período inválido cai na edição atual', function () {
    const agora = em('2026-11-30T12:00:00-03:00');
    assert.equal(ev.resolverPeriodo('ed:2026-13', agora).periodo, 'ed:2026-12');
    assert.equal(ev.resolverPeriodo("'; DROP", agora).periodo, 'ed:2026-12');
    assert.equal(ev.resolverPeriodo('all', agora).inicio, null);
    const hoje = ev.resolverPeriodo('today', agora);
    assert.equal(hoje.inicio, '2026-11-30T03:00:00.000Z');
    assert.equal(hoje.fim, '2026-12-01T03:00:00.000Z');
});
