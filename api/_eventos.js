'use strict';

// ─────────────────────────────────────────────────────────────
//  Edições da Hamburgada
//
//  A data de cada edição é MARCADA no painel por um responsável
//  (tabela `events`, migração 005). Normalmente é o último sábado
//  do mês, mas pode ser adiada: basta mudar a data.
//
//  Janela de pedidos de uma edição (horário de Brasília):
//    início = dia seguinte à edição anterior, 00:00
//             (a primeira edição cadastrada começa no dia em que foi
//              cadastrada — ou no próprio dia dela, se for antes)
//    fim    = fim do dia da edição (23:59)
//
//  Depois que a última edição passa e ninguém marcou a próxima, os
//  pedidos novos caem em "Próxima Hamburgada (data a definir)" —
//  nenhum pedido fica sem edição. Quando a data for marcada, esses
//  pedidos passam a contar nela.
//
//  Brasília não tem horário de verão desde 2019: fuso fixo -03:00.
// ─────────────────────────────────────────────────────────────
const { sql } = require('@vercel/postgres');

const FUSO_MS = 3 * 60 * 60 * 1000;
const DIA_MS = 24 * 60 * 60 * 1000;
const SEMANA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const DATA_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

// Datas de calendário são Date em UTC 00:00.
function diaDeTexto(texto) {
    const m = DATA_RE.exec(String(texto || ''));
    if (!m) return null;
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    // Recusa 31/02 e afins (o Date "rola" para o mês seguinte).
    if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) {
        return null;
    }
    return d;
}

function textoDeDia(d) {
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' +
        String(d.getUTCDate()).padStart(2, '0');
}

function diaEmBrasilia(instante) {
    const local = new Date(new Date(instante).getTime() - FUSO_MS);
    return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()));
}

function meiaNoiteBrasilia(dia) {
    return new Date(dia.getTime() + FUSO_MS);
}

function rotuloDeDia(dia) {
    return SEMANA[dia.getUTCDay()] + ' ' + String(dia.getUTCDate()).padStart(2, '0') + '/' +
        String(dia.getUTCMonth() + 1).padStart(2, '0') + '/' + dia.getUTCFullYear();
}

// Monta as edições a partir das datas cadastradas.
//   eventos: [{ id, data: 'AAAA-MM-DD', criado_em }] em qualquer ordem
// Devolve { edicoes (mais nova primeiro), atual (chave) }.
function montarEdicoes(eventos, agora) {
    const hoje = diaEmBrasilia(agora || new Date());
    const ordenados = eventos.slice().sort(function (a, b) { return a.data < b.data ? -1 : 1; });

    const lista = ordenados.map(function (e, i) {
        const dia = diaDeTexto(e.data);
        let inicioDia;
        if (i === 0) {
            const criado = diaEmBrasilia(e.criado_em || agora || new Date());
            inicioDia = criado.getTime() < dia.getTime() ? criado : dia;
        } else {
            inicioDia = new Date(diaDeTexto(ordenados[i - 1].data).getTime() + DIA_MS);
        }
        return {
            chave: String(e.id),
            id: Number(e.id),
            data: e.data,
            rotulo: 'Hamburgada de ' + rotuloDeDia(dia),
            inicio: meiaNoiteBrasilia(inicioDia).toISOString(),
            inicio_rotulo: rotuloDeDia(inicioDia),
            fim: meiaNoiteBrasilia(new Date(dia.getTime() + DIA_MS)).toISOString(),
            passou: hoje.getTime() > dia.getTime(),
            hoje: hoje.getTime() === dia.getTime(),
            dias_para: Math.round((dia.getTime() - hoje.getTime()) / DIA_MS),
            aberta: false
        };
    });

    const ultima = lista[lista.length - 1];
    if (!ultima || ultima.passou) {
        lista.push({
            chave: 'proxima',
            id: null,
            data: null,
            rotulo: 'Próxima Hamburgada (data a definir)',
            inicio: ultima ? ultima.fim : null,
            inicio_rotulo: ultima ? rotuloDeDia(new Date(diaDeTexto(ultima.data).getTime() + DIA_MS)) : null,
            fim: null,
            passou: false,
            hoje: false,
            dias_para: null,
            aberta: true
        });
    }

    // Atual = a primeira que ainda não passou (ou o "a definir").
    const atual = lista.find(function (e) { return !e.passou; });
    return { edicoes: lista.reverse(), atual: atual.chave };
}

async function listarEventos() {
    try {
        const r = await sql`
            SELECT id, event_date::text AS data, created_at AS criado_em
            FROM events
            ORDER BY event_date
        `;
        return r.rows;
    } catch (err) {
        if (err && err.code === '42P01') { // tabela ainda não existe
            console.error('Tabela events não existe — rode migrations/005_datas_hamburgada.sql');
            return [];
        }
        throw err;
    }
}

async function carregarEdicoes(agora) {
    return montarEdicoes(await listarEventos(), agora);
}

// Converte o filtro de período do painel em { periodo, inicio, fim }.
//   'ed:<id>' / 'ed:proxima' → janela daquela edição
//   'today' → hoje em Brasília · '7d' → últimas 168h · 'all' → tudo
// Valor desconhecido cai na edição atual.
function resolverPeriodo(periodo, info, agora) {
    agora = agora || new Date();
    const p = String(periodo || '');

    if (p === 'all') return { periodo: 'all', inicio: null, fim: null };
    if (p === '7d') return { periodo: '7d', inicio: new Date(agora.getTime() - 7 * DIA_MS).toISOString(), fim: null };
    if (p === 'today') {
        const inicio = meiaNoiteBrasilia(diaEmBrasilia(agora));
        return { periodo: 'today', inicio: inicio.toISOString(), fim: new Date(inicio.getTime() + DIA_MS).toISOString() };
    }

    const chave = p.startsWith('ed:') ? p.slice(3) : info.atual;
    const ed = info.edicoes.find(function (e) { return e.chave === chave; }) ||
        info.edicoes.find(function (e) { return e.chave === info.atual; });
    return { periodo: 'ed:' + ed.chave, inicio: ed.inicio, fim: ed.fim };
}

module.exports = {
    montarEdicoes, carregarEdicoes, listarEventos, resolverPeriodo,
    diaDeTexto, textoDeDia, diaEmBrasilia, rotuloDeDia
};
