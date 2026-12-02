'use strict';

// ─────────────────────────────────────────────────────────────
//  /api/admin-events — data das Hamburgadas
//
//  GET  → edições (mais nova primeiro), a atual e a data sugerida
//  POST → { action, ... }
//     preview { data, id?, inicio? }        simula sem gravar
//     create  { data, inicio?, confirmar? } marca a próxima Hamburgada
//     update  { id, data, inicio?, confirmar? } muda a data (adiar)
//     delete  { id }                         desmarca (só a última)
//
//  `inicio` ("contar pedidos a partir de") só existe na PRIMEIRA
//  edição; nas outras o início é o dia seguinte à anterior.
//
//  ── Validação por trás ──
//  Antes de gravar, o servidor simula a mudança e conta os pedidos
//  que entram na edição. Situações suspeitas viram AVISOS:
//    confirmar → só grava com { confirmar: true }
//    info      → só informa
//  Assim, data errada (ano trocado, colada na anterior, já passada)
//  não passa sem alguém ver e confirmar.
// ─────────────────────────────────────────────────────────────
const { sql } = require('@vercel/postgres');
const { checkAdminAuth } = require('./_auth');
const E = require('./_eventos');

const LONGE_DIAS = 60;
const INICIO_MAX_DIAS = 120;
const OLHAR_ANTES_DIAS = 14;

class Invalido extends Error {
    constructor(msg, status, extra) { super(msg); this.status = status || 400; this.extra = extra; }
}

function dataValida(valor, campo) {
    const dia = E.diaDeTexto(valor);
    if (!dia) throw new Invalido((campo || 'Data') + ' inválida.');
    const ano = dia.getUTCFullYear();
    if (ano < 2024 || ano > 2100) throw new Invalido((campo || 'Data') + ' fora do intervalo permitido.');
    return String(valor);
}

function idValido(valor) {
    const n = Number(valor);
    if (!Number.isInteger(n) || n < 1) throw new Invalido('Edição inválida.');
    return n;
}

function rotulo(data) { return E.rotuloDeDia(E.diaDeTexto(data)); }
function diasEntre(a, b) { return Math.round((E.diaDeTexto(b) - E.diaDeTexto(a)) / 86400000); }
function plural(n, um, varios) { return n + ' ' + (n === 1 ? um : varios); }

async function contarPedidos(inicio, fim) {
    const r = await sql`
        SELECT count(*) FILTER (WHERE status <> 'rejected')::int AS pedidos,
               count(*) FILTER (WHERE status = 'approved')::int AS pagos
        FROM orders
        WHERE (${inicio}::timestamptz IS NULL OR created_at >= ${inicio}::timestamptz)
          AND (${fim}::timestamptz IS NULL OR created_at < ${fim}::timestamptz)
    `;
    return r.rows[0];
}

// Simula a mudança e devolve { lista, alvo, resumo, avisos }.
async function simular(eventos, acao, body) {
    const hoje = E.textoDeDia(E.diaEmBrasilia(new Date()));
    const data = dataValida(body.data);
    let lista;
    let chaveAlvo;
    let original = null;

    if (acao === 'create') {
        const ultima = eventos[eventos.length - 1];
        if (ultima && data <= ultima.data) {
            throw new Invalido('A nova data precisa ser depois da última Hamburgada (' + rotulo(ultima.data) + ').');
        }
        lista = eventos.concat([{ id: 'novo', data: data, inicio_contagem: null }]);
        chaveAlvo = 'novo';
    } else {
        const id = idValido(body.id);
        const pos = eventos.findIndex(function (e) { return Number(e.id) === id; });
        if (pos === -1) throw new Invalido('Edição não encontrada.', 404);
        const anterior = eventos[pos - 1];
        const seguinte = eventos[pos + 1];
        if (anterior && data <= anterior.data) {
            throw new Invalido('A data precisa ser depois da Hamburgada anterior (' + rotulo(anterior.data) + ').');
        }
        if (seguinte && data >= seguinte.data) {
            throw new Invalido('A data precisa ser antes da Hamburgada seguinte (' + rotulo(seguinte.data) + ').');
        }
        original = eventos[pos];
        lista = eventos.map(function (e) { return Number(e.id) === id ? Object.assign({}, e, { data: data }) : e; });
        chaveAlvo = String(id);
    }

    // "Contar a partir de": só a primeira edição tem.
    const ehPrimeira = lista.findIndex(function (e) { return String(e.id) === chaveAlvo; }) === 0;
    if (body.inicio != null && body.inicio !== '') {
        if (!ehPrimeira) throw new Invalido('Só a primeira Hamburgada cadastrada tem "contar a partir de".');
        const inicio = dataValida(body.inicio, 'Início da contagem');
        if (inicio > data) throw new Invalido('O início da contagem precisa ser antes da data da Hamburgada.');
        if (diasEntre(inicio, data) > INICIO_MAX_DIAS) {
            throw new Invalido('O início da contagem pode ser no máximo ' + INICIO_MAX_DIAS + ' dias antes da Hamburgada.');
        }
        lista = lista.map(function (e) { return String(e.id) === chaveAlvo ? Object.assign({}, e, { inicio_contagem: inicio }) : e; });
    }

    const info = E.montarEdicoes(lista);
    const alvo = info.edicoes.find(function (e) { return e.chave === chaveAlvo; });
    const contagem = await contarPedidos(alvo.inicio, alvo.fim);
    const resumo = {
        data: data,
        rotulo: rotulo(data),
        inicio_dia: alvo.inicio_dia,
        inicio_rotulo: alvo.inicio_rotulo,
        primeira: ehPrimeira,
        pedidos: contagem.pedidos,
        pagos: contagem.pagos
    };

    const avisos = [];
    const pos = lista.findIndex(function (e) { return String(e.id) === chaveAlvo; });
    const anterior = lista[pos - 1];
    const seguinte = lista[pos + 1];

    if (data < hoje) {
        avisos.push({ tipo: 'confirmar', codigo: 'ja_passou', texto: 'Essa data já passou (' + rotulo(data) + ').' });
    }
    if (diasEntre(hoje, data) > LONGE_DIAS) {
        avisos.push({ tipo: 'confirmar', codigo: 'longe', texto: 'Fica a ' + diasEntre(hoje, data) + ' dias daqui — confira o mês e o ano.' });
    }
    if (anterior && diasEntre(anterior.data, data) < E.INTERVALO_MINIMO_DIAS) {
        avisos.push({
            tipo: 'confirmar', codigo: 'perto_da_anterior',
            texto: 'Fica a só ' + plural(diasEntre(anterior.data, data), 'dia', 'dias') + ' da Hamburgada anterior (' + rotulo(anterior.data) +
                '). As Hamburgadas são mensais — o normal é pelo menos ' + E.INTERVALO_MINIMO_DIAS + ' dias de distância.'
        });
    }
    if (seguinte && diasEntre(data, seguinte.data) < E.INTERVALO_MINIMO_DIAS) {
        avisos.push({
            tipo: 'confirmar', codigo: 'perto_da_seguinte',
            texto: 'Fica a só ' + plural(diasEntre(data, seguinte.data), 'dia', 'dias') + ' da Hamburgada seguinte (' + rotulo(seguinte.data) + ').'
        });
    }

    // Adiantar a data tira pedidos desta edição (vão para a seguinte
    // ou para "data a definir"). Isso precisa de confirmação.
    if (original) {
        const antes = E.montarEdicoes(eventos).edicoes.find(function (e) { return e.chave === chaveAlvo; });
        const r = await sql`
            SELECT count(*)::int AS n FROM orders
            WHERE status <> 'rejected'
              AND created_at >= ${antes.inicio}::timestamptz AND created_at < ${antes.fim}::timestamptz
              AND NOT (created_at >= ${alvo.inicio}::timestamptz AND created_at < ${alvo.fim}::timestamptz)
        `;
        if (r.rows[0].n > 0) {
            avisos.push({
                tipo: 'confirmar', codigo: 'pedidos_saem',
                texto: plural(r.rows[0].n, 'pedido sai', 'pedidos saem') + ' desta Hamburgada com a data nova (' +
                    (seguinte ? 'vão para a seguinte' : 'ficam em "data a definir"') + ').'
            });
        }
    }

    // Primeira edição: avisa se há pedidos logo antes do início, que
    // não vão entrar em Hamburgada nenhuma. Só informa — normalmente
    // são da Hamburgada anterior, que não foi cadastrada.
    if (ehPrimeira) {
        const desde = E.meiaNoiteBrasilia(E.maisDias(E.diaDeTexto(alvo.inicio_dia), -OLHAR_ANTES_DIAS)).toISOString();
        const fora = await contarPedidos(desde, alvo.inicio);
        if (fora.pedidos > 0) {
            avisos.push({
                tipo: 'info', codigo: 'pedidos_antes',
                texto: plural(fora.pedidos, 'pedido feito', 'pedidos feitos') + ' nos ' + OLHAR_ANTES_DIAS + ' dias antes de ' + alvo.inicio_rotulo +
                    ' não entra' + (fora.pedidos === 1 ? '' : 'm') + ' em nenhuma Hamburgada. Se for' + (fora.pedidos === 1 ? '' : 'em') +
                    ' desta, mude o "contar pedidos a partir de".'
            });
        }
    }

    return { lista: lista, alvo: alvo, resumo: resumo, avisos: avisos, ehPrimeira: ehPrimeira };
}

async function gravar(acao, body, sim) {
    const inicio = sim.ehPrimeira && body.inicio ? String(body.inicio) : null;
    try {
        if (acao === 'create') {
            const r = await sql`INSERT INTO events (event_date, count_from) VALUES (${sim.resumo.data}::date, ${inicio}::date) RETURNING id`;
            return Number(r.rows[0].id);
        }
        const id = Number(body.id);
        if (inicio) {
            await sql`UPDATE events SET event_date = ${sim.resumo.data}::date, count_from = ${inicio}::date, updated_at = now() WHERE id = ${id}`;
        } else {
            // count_from não pode passar da data: limpa se ficou depois.
            await sql`
                UPDATE events
                SET event_date = ${sim.resumo.data}::date,
                    count_from = CASE WHEN count_from > ${sim.resumo.data}::date THEN NULL ELSE count_from END,
                    updated_at = now()
                WHERE id = ${id}`;
        }
        return id;
    } catch (err) {
        if (err && err.code === '42703') {
            // Migração 007 não rodou: sem "contar a partir de".
            if (inicio) throw new Invalido('Rode a migração 007 no banco para usar "contar pedidos a partir de".', 503);
            if (acao === 'create') {
                const r = await sql`INSERT INTO events (event_date) VALUES (${sim.resumo.data}::date) RETURNING id`;
                return Number(r.rows[0].id);
            }
            await sql`UPDATE events SET event_date = ${sim.resumo.data}::date, updated_at = now() WHERE id = ${Number(body.id)}`;
            return Number(body.id);
        }
        throw err;
    }
}

async function executar(body) {
    const eventos = await E.listarEventos();
    const acao = body.action;

    if (acao === 'delete') {
        const id = idValido(body.id);
        const pos = eventos.findIndex(function (e) { return Number(e.id) === id; });
        if (pos === -1) throw new Invalido('Edição não encontrada.', 404);
        if (pos !== eventos.length - 1) {
            throw new Invalido('Só dá para desmarcar a última Hamburgada cadastrada.', 409);
        }
        await sql`DELETE FROM events WHERE id = ${id}`;
        console.log('Hamburgada desmarcada:', eventos[pos].data);
        return { id: id };
    }

    if (acao !== 'preview' && acao !== 'create' && acao !== 'update') throw new Invalido('Ação inválida.');

    const sim = await simular(eventos, acao === 'preview' ? (body.id ? 'update' : 'create') : acao, body);
    if (acao === 'preview') return { resumo: sim.resumo, avisos: sim.avisos };

    const pendentes = sim.avisos.filter(function (a) { return a.tipo === 'confirmar'; });
    if (pendentes.length && body.confirmar !== true) {
        throw new Invalido(pendentes.map(function (a) { return a.texto; }).join(' '), 409, {
            precisa_confirmar: true, resumo: sim.resumo, avisos: sim.avisos
        });
    }

    const id = await gravar(acao, body, sim);
    console.log('Hamburgada', acao === 'create' ? 'marcada' : 'alterada', id, sim.resumo.data,
        'pedidos:', sim.resumo.pedidos, pendentes.length ? 'confirmou: ' + pendentes.map(function (a) { return a.codigo; }).join(',') : '');
    return { id: id, resumo: sim.resumo };
}

module.exports = async (req, res) => {
    const denied = checkAdminAuth(req);
    if (denied) {
        return res.status(denied.status).json({ error: denied.error });
    }

    res.setHeader('Cache-Control', 'no-store, max-age=0');

    try {
        if (req.method === 'GET') {
            return res.status(200).json(E.montarEdicoes(await E.listarEventos()));
        }
        if (req.method === 'POST') {
            const body = req.body && typeof req.body === 'object' ? req.body : {};
            const r = await executar(body);
            if (body.action === 'preview') return res.status(200).json(Object.assign({ ok: true }, r));
            return res.status(200).json(Object.assign({ ok: true }, r, E.montarEdicoes(await E.listarEventos())));
        }
        res.setHeader('Allow', 'GET, POST');
        return res.status(405).json({ error: 'Método não permitido.' });
    } catch (err) {
        if (err instanceof Invalido) {
            return res.status(err.status).json(Object.assign({ error: err.message }, err.extra || {}));
        }
        if (err && err.code === '23505') return res.status(409).json({ error: 'Já existe uma Hamburgada nessa data.' });
        if (err && err.code === '42P01') return res.status(503).json({ error: 'Rode a migração 005 no banco antes de marcar datas.' });
        console.error('Erro em admin-events:', err);
        return res.status(500).json({ error: 'Erro ao salvar a data.' });
    }
};
