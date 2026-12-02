'use strict';

// ─────────────────────────────────────────────────────────────
//  Edições da Hamburgada
//
//  A data de cada edição é MARCADA no painel por um responsável
//  (tabela `events`). Normalmente é o último sábado do mês, mas pode
//  ser adiada: basta mudar a data.
//
//  REGRA: todo pedido pertence a exatamente uma edição.
//    início = dia seguinte à edição anterior, 00:00 (Brasília)
//             · a PRIMEIRA edição cadastrada começa em `count_from`
//               (migração 007) — por padrão, o dia seguinte ao último
//               sábado do mês anterior ao dela
//    fim    = fim do dia da edição (23:59)
//  Depois que a última edição passa e ninguém marcou a próxima, os
//  pedidos novos ficam em "Próxima Hamburgada (data a definir)" e
//  entram nela quando a data for marcada.
//
//  Brasília não tem horário de verão desde 2019: fuso fixo -03:00.
// ─────────────────────────────────────────────────────────────
const { sql } = require('@vercel/postgres');

const FUSO_MS = 3 * 60 * 60 * 1000;
const DIA_MS = 24 * 60 * 60 * 1000;
const SEMANA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const DATA_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SABADO = 6;
// Hamburgadas são mensais: menos que isso entre duas é provável engano.
const INTERVALO_MINIMO_DIAS = 15;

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

function maisDias(dia, n) { return new Date(dia.getTime() + n * DIA_MS); }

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

function ultimoSabadoDoMes(ano, mes0) {
    const ultimo = new Date(Date.UTC(ano, mes0 + 1, 0));
    return new Date(Date.UTC(ano, mes0, ultimo.getUTCDate() - ((ultimo.getUTCDay() - SABADO + 7) % 7)));
}

// Início padrão da primeira edição: dia seguinte ao último sábado
// do mês anterior (quando teria sido a Hamburgada anterior).
function inicioPadraoDaPrimeira(diaDoEvento) {
    let sab = ultimoSabadoDoMes(diaDoEvento.getUTCFullYear(), diaDoEvento.getUTCMonth() - 1);
    // Evento no começo do mês, antes de um "último sábado" muito recente?
    // Garante pelo menos uma semana de janela.
    if (maisDias(sab, 7).getTime() > diaDoEvento.getTime()) {
        sab = ultimoSabadoDoMes(diaDoEvento.getUTCFullYear(), diaDoEvento.getUTCMonth() - 2);
    }
    return maisDias(sab, 1);
}

// Sugestão para a próxima data: o primeiro "último sábado do mês" a
// partir de hoje que fique a pelo menos 15 dias da anterior.
function sugerirData(ultimaData, agora) {
    const hoje = diaEmBrasilia(agora || new Date());
    const minimo = ultimaData ? maisDias(diaDeTexto(ultimaData), INTERVALO_MINIMO_DIAS) : hoje;
    const piso = minimo.getTime() > hoje.getTime() ? minimo : hoje;
    for (let i = 0; i < 4; i++) {
        const sab = ultimoSabadoDoMes(piso.getUTCFullYear(), piso.getUTCMonth() + i);
        if (sab.getTime() >= piso.getTime()) return textoDeDia(sab);
    }
    return null;
}

// Monta as edições a partir das datas cadastradas.
//   eventos: [{ id, data: 'AAAA-MM-DD', inicio_contagem?: 'AAAA-MM-DD' }]
// Devolve { edicoes (mais nova primeiro), atual (chave), sugestao }.
function montarEdicoes(eventos, agora) {
    const hoje = diaEmBrasilia(agora || new Date());
    const ordenados = eventos.slice().sort(function (a, b) { return a.data < b.data ? -1 : 1; });

    const lista = ordenados.map(function (e, i) {
        const dia = diaDeTexto(e.data);
        let inicioDia;
        if (i === 0) {
            inicioDia = (e.inicio_contagem && diaDeTexto(e.inicio_contagem)) || inicioPadraoDaPrimeira(dia);
            if (inicioDia.getTime() > dia.getTime()) inicioDia = dia;
        } else {
            inicioDia = maisDias(diaDeTexto(ordenados[i - 1].data), 1);
        }
        return {
            chave: String(e.id),
            id: Number(e.id),
            data: e.data,
            rotulo: 'Hamburgada de ' + rotuloDeDia(dia),
            primeira: i === 0,
            inicio_dia: textoDeDia(inicioDia),
            inicio: meiaNoiteBrasilia(inicioDia).toISOString(),
            inicio_rotulo: rotuloDeDia(inicioDia),
            fim: meiaNoiteBrasilia(maisDias(dia, 1)).toISOString(),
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
            primeira: !ultima,
            inicio_dia: ultima ? textoDeDia(maisDias(diaDeTexto(ultima.data), 1)) : null,
            inicio: ultima ? ultima.fim : null,
            inicio_rotulo: ultima ? rotuloDeDia(maisDias(diaDeTexto(ultima.data), 1)) : null,
            fim: null,
            passou: false,
            hoje: false,
            dias_para: null,
            aberta: true
        });
    }

    const atual = lista.find(function (e) { return !e.passou; });
    return {
        edicoes: lista.reverse(),
        atual: atual.chave,
        sugestao: sugerirData(ultima ? ultima.data : null, agora),
        intervalo_minimo_dias: INTERVALO_MINIMO_DIAS
    };
}

async function listarEventos() {
    try {
        const r = await sql`
            SELECT id, event_date::text AS data, count_from::text AS inicio_contagem
            FROM events
            ORDER BY event_date
        `;
        return r.rows;
    } catch (err) {
        if (err && err.code === '42703') { // coluna count_from ainda não existe (migração 007)
            const r = await sql`SELECT id, event_date::text AS data FROM events ORDER BY event_date`;
            return r.rows;
        }
        if (err && err.code === '42P01') { // tabela events ainda não existe (migração 005)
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
    montarEdicoes, carregarEdicoes, listarEventos, resolverPeriodo, sugerirData,
    diaDeTexto, textoDeDia, diaEmBrasilia, rotuloDeDia, maisDias, meiaNoiteBrasilia,
    INTERVALO_MINIMO_DIAS
};
