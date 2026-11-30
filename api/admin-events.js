'use strict';

// ─────────────────────────────────────────────────────────────
//  /api/admin-events — data das Hamburgadas
//
//  GET  → edições (mais nova primeiro) e a atual
//  POST → { action, ... }
//     create { data: 'AAAA-MM-DD' }        marca a próxima Hamburgada
//     update { id, data: 'AAAA-MM-DD' }    muda a data (adiamento)
//     delete { id }                        desmarca (só a última)
//
//  Regras: as datas ficam sempre em ordem — uma nova precisa ser
//  depois da última; mudar a data não pode passar da vizinha. Mudar
//  ou desmarcar NÃO mexe em pedido nenhum: só muda em que edição
//  cada pedido é contado.
// ─────────────────────────────────────────────────────────────
const { sql } = require('@vercel/postgres');
const { checkAdminAuth } = require('./_auth');
const { listarEventos, montarEdicoes, diaDeTexto, rotuloDeDia } = require('./_eventos');

class Invalido extends Error {
    constructor(msg, status) { super(msg); this.status = status || 400; }
}

function dataValida(valor) {
    const dia = diaDeTexto(valor);
    if (!dia) throw new Invalido('Data inválida.');
    const ano = dia.getUTCFullYear();
    if (ano < 2024 || ano > 2100) throw new Invalido('Data fora do intervalo permitido.');
    return String(valor);
}

function idValido(valor) {
    const n = Number(valor);
    if (!Number.isInteger(n) || n < 1) throw new Invalido('Edição inválida.');
    return n;
}

function rotulo(data) { return rotuloDeDia(diaDeTexto(data)); }

async function executar(body) {
    const eventos = await listarEventos();
    const acao = body.action;

    if (acao === 'create') {
        const data = dataValida(body.data);
        const ultima = eventos[eventos.length - 1];
        if (ultima && data <= ultima.data) {
            throw new Invalido('A nova data precisa ser depois da última Hamburgada (' + rotulo(ultima.data) + ').');
        }
        const r = await sql`INSERT INTO events (event_date) VALUES (${data}::date) RETURNING id`;
        console.log('Hamburgada marcada:', data);
        return { id: Number(r.rows[0].id) };
    }

    const id = idValido(body.id);
    const pos = eventos.findIndex(function (e) { return Number(e.id) === id; });
    if (pos === -1) throw new Invalido('Edição não encontrada.', 404);

    if (acao === 'update') {
        const data = dataValida(body.data);
        const anterior = eventos[pos - 1];
        const seguinte = eventos[pos + 1];
        if (anterior && data <= anterior.data) {
            throw new Invalido('A data precisa ser depois da Hamburgada anterior (' + rotulo(anterior.data) + ').');
        }
        if (seguinte && data >= seguinte.data) {
            throw new Invalido('A data precisa ser antes da Hamburgada seguinte (' + rotulo(seguinte.data) + ').');
        }
        await sql`UPDATE events SET event_date = ${data}::date, updated_at = now() WHERE id = ${id}`;
        console.log('Hamburgada', id, 'mudou de', eventos[pos].data, 'para', data);
        return { id: id };
    }

    if (acao === 'delete') {
        if (pos !== eventos.length - 1) {
            throw new Invalido('Só dá para desmarcar a última Hamburgada cadastrada.', 409);
        }
        await sql`DELETE FROM events WHERE id = ${id}`;
        console.log('Hamburgada desmarcada:', eventos[pos].data);
        return { id: id };
    }

    throw new Invalido('Ação inválida.');
}

module.exports = async (req, res) => {
    const denied = checkAdminAuth(req);
    if (denied) {
        return res.status(denied.status).json({ error: denied.error });
    }

    res.setHeader('Cache-Control', 'no-store, max-age=0');

    try {
        if (req.method === 'GET') {
            return res.status(200).json(montarEdicoes(await listarEventos()));
        }
        if (req.method === 'POST') {
            const body = req.body && typeof req.body === 'object' ? req.body : {};
            const r = await executar(body);
            return res.status(200).json(Object.assign({ ok: true }, r, montarEdicoes(await listarEventos())));
        }
        res.setHeader('Allow', 'GET, POST');
        return res.status(405).json({ error: 'Método não permitido.' });
    } catch (err) {
        if (err instanceof Invalido) return res.status(err.status).json({ error: err.message });
        if (err && err.code === '23505') return res.status(409).json({ error: 'Já existe uma Hamburgada nessa data.' });
        if (err && err.code === '42P01') return res.status(503).json({ error: 'Rode a migração 005 no banco antes de marcar datas.' });
        console.error('Erro em admin-events:', err);
        return res.status(500).json({ error: 'Erro ao salvar a data.' });
    }
};
