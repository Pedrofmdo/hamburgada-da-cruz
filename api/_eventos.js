'use strict';

// ─────────────────────────────────────────────────────────────
//  Edições da Hamburgada
//
//  O evento acontece uma vez por mês, no ÚLTIMO SÁBADO (é o que o
//  site diz em "Sobre" e em "Contato"). Cada pedido pertence a uma
//  edição: a que acontece no primeiro último-sábado a partir da
//  data do pedido. Assim, quem encomenda na terça cai na edição do
//  sábado seguinte, e o painel mostra tudo junto no dia do evento.
//
//  Janela de uma edição: do dia seguinte ao evento anterior (00:00)
//  até o fim do dia do evento (23:59), no horário de Brasília.
//
//  Brasília não tem horário de verão desde 2019, por isso o fuso é
//  fixo em -03:00.
// ─────────────────────────────────────────────────────────────

const DIA_DO_EVENTO = 6;          // 0 = domingo ... 6 = sábado
const FUSO_MS = 3 * 60 * 60 * 1000; // UTC-3
const DIA_MS = 24 * 60 * 60 * 1000;
const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho',
    'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

// Datas de calendário são representadas como Date em UTC 00:00.
function ultimoDiaDoEvento(ano, mes0) {
    const ultimoDoMes = new Date(Date.UTC(ano, mes0 + 1, 0));
    const recuo = (ultimoDoMes.getUTCDay() - DIA_DO_EVENTO + 7) % 7;
    return new Date(Date.UTC(ano, mes0, ultimoDoMes.getUTCDate() - recuo));
}

// Data de calendário de hoje em Brasília.
function diaEmBrasilia(agora) {
    const local = new Date(agora.getTime() - FUSO_MS);
    return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()));
}

// Meia-noite de Brasília daquele dia de calendário, como instante real.
function meiaNoiteBrasilia(dia) {
    return new Date(dia.getTime() + FUSO_MS);
}

function chaveDe(dia) {
    return dia.getUTCFullYear() + '-' + String(dia.getUTCMonth() + 1).padStart(2, '0');
}

// Edição do momento: a deste mês se o evento ainda não passou,
// senão a do mês que vem. No próprio dia do evento é a de hoje.
function edicaoAtual(agora) {
    const hoje = diaEmBrasilia(agora || new Date());
    let evento = ultimoDiaDoEvento(hoje.getUTCFullYear(), hoje.getUTCMonth());
    if (hoje.getTime() > evento.getTime()) {
        evento = ultimoDiaDoEvento(hoje.getUTCFullYear(), hoje.getUTCMonth() + 1);
    }
    return chaveDe(evento);
}

const CHAVE_RE = /^(20\d{2})-(0[1-9]|1[0-2])$/;

function chaveValida(chave) {
    return CHAVE_RE.test(String(chave || ''));
}

// { inicio, fim } como Date (fim exclusivo) e o dia do evento.
function janelaDaEdicao(chave) {
    const m = CHAVE_RE.exec(String(chave || ''));
    if (!m) return null;
    const ano = Number(m[1]);
    const mes0 = Number(m[2]) - 1;
    const evento = ultimoDiaDoEvento(ano, mes0);
    const anterior = ultimoDiaDoEvento(ano, mes0 - 1);
    return {
        inicio: meiaNoiteBrasilia(new Date(anterior.getTime() + DIA_MS)),
        fim: meiaNoiteBrasilia(new Date(evento.getTime() + DIA_MS)),
        dia: evento
    };
}

function rotuloDaEdicao(chave) {
    const j = janelaDaEdicao(chave);
    if (!j) return '';
    const d = j.dia;
    return MESES[d.getUTCMonth()] + '/' + d.getUTCFullYear() + ' · sáb ' +
        String(d.getUTCDate()).padStart(2, '0') + '/' + String(d.getUTCMonth() + 1).padStart(2, '0');
}

// A edição atual e as `quantas` anteriores, da mais nova para a mais velha.
function listarEdicoes(agora, quantas) {
    const atual = edicaoAtual(agora);
    const ano = Number(atual.slice(0, 4));
    const mes0 = Number(atual.slice(5, 7)) - 1;
    const lista = [];
    for (let i = 0; i <= quantas; i++) {
        const chave = chaveDe(new Date(Date.UTC(ano, mes0 - i, 1)));
        lista.push({ chave: chave, rotulo: rotuloDaEdicao(chave), atual: i === 0 });
    }
    return lista;
}

// Converte o filtro de período do painel em { inicio, fim } (ISO ou null).
//   'ed:2026-12' → janela daquela edição
//   'today'      → hoje, em Brasília
//   '7d'         → últimas 168 horas
//   'all'        → sem filtro
// Valor desconhecido cai na edição atual.
function resolverPeriodo(periodo, agora) {
    agora = agora || new Date();
    const p = String(periodo || '');

    if (p === 'all') return { periodo: 'all', inicio: null, fim: null };
    if (p === '7d') return { periodo: '7d', inicio: new Date(agora.getTime() - 7 * DIA_MS).toISOString(), fim: null };
    if (p === 'today') {
        const inicio = meiaNoiteBrasilia(diaEmBrasilia(agora));
        return { periodo: 'today', inicio: inicio.toISOString(), fim: new Date(inicio.getTime() + DIA_MS).toISOString() };
    }

    const chave = p.startsWith('ed:') && chaveValida(p.slice(3)) ? p.slice(3) : edicaoAtual(agora);
    const j = janelaDaEdicao(chave);
    return { periodo: 'ed:' + chave, inicio: j.inicio.toISOString(), fim: j.fim.toISOString() };
}

module.exports = {
    edicaoAtual, janelaDaEdicao, rotuloDaEdicao, listarEdicoes, resolverPeriodo, chaveValida
};
