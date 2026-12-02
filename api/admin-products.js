'use strict';

// ─────────────────────────────────────────────────────────────
//  /api/admin-products — aba "Estoque" do painel
//
//  GET  → todos os produtos (inclusive fora do cardápio), com o
//         estoque e quanto cada um vendeu na edição atual.
//  POST → { action, ... }
//     create        { name, description, category, price_cents, image, stock }
//     update        { id, name, description, category, price_cents, image }
//     set_stock     { id, stock }        stock: inteiro ≥ 0 ou null (sem controle)
//     add_stock     { id, amount }       soma (ou subtrai) de forma atômica
//     set_available { id, available }    "Marcar esgotado" / "Voltar a vender"
//     set_active    { id, active }       tira do / volta ao cardápio
//     move          { id, direction }    'up' | 'down' dentro da categoria
//
//  image: uma das fotos do site (IMGS/...) ou uma enviada pelo painel
//  (api/product-image?id=N, ver admin-upload-image.js).
//
//  Protegido pela senha do painel. Produto nunca é apagado: pedidos
//  antigos apontam para ele. "Tirar do cardápio" só o esconde.
// ─────────────────────────────────────────────────────────────
const { sql } = require('@vercel/postgres');
const { checkAdminAuth } = require('./_auth');
const { CATEGORIAS, IMAGENS, IMAGEM_PADRAO, listarProdutos, aVenda, fotoValida } = require('./_catalog');
const { carregarEdicoes } = require('./_eventos');

const MAX_ESTOQUE = 100000;

class Invalido extends Error {
    constructor(msg, status) { super(msg); this.status = status || 400; }
}

function texto(valor, campo, min, max) {
    const t = String(valor == null ? '' : valor)
        .replace(/[\u0000-\u001F\u007F​-‏‪-‮⁦-⁩]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (t.length < min) throw new Invalido(campo + (min > 0 ? ' é obrigatório.' : ' inválido.'));
    if (t.length > max) throw new Invalido(campo + ' pode ter no máximo ' + max + ' caracteres.');
    return t;
}

function preco(valor) {
    const n = Number(valor);
    if (!Number.isInteger(n) || n < 100 || n > 100000) {
        throw new Invalido('Preço deve ser entre R$ 1,00 e R$ 1.000,00.');
    }
    return n;
}

function categoria(valor) {
    if (CATEGORIAS.indexOf(valor) === -1) throw new Invalido('Categoria inválida.');
    return valor;
}

async function imagem(valor, cat) {
    if (valor == null || valor === '') return IMAGEM_PADRAO[cat];
    if (typeof valor !== 'string' || !(await fotoValida(valor))) throw new Invalido('Foto inválida.');
    return valor;
}

function estoque(valor) {
    if (valor === null || valor === '' || valor === undefined) return null;
    const n = Number(valor);
    if (!Number.isInteger(n) || n < 0 || n > MAX_ESTOQUE) {
        throw new Invalido('Estoque deve ser um número inteiro entre 0 e ' + MAX_ESTOQUE + ', ou vazio para sem controle.');
    }
    return n;
}

function idDe(valor) {
    const n = Number(valor);
    if (!Number.isInteger(n) || n < 1) throw new Invalido('Produto inválido.');
    return n;
}

// Quanto de cada produto foi vendido (pago) na edição atual.
async function vendidosNaEdicao(ed) {
    const r = await sql`
        SELECT (e ->> 'id')::int AS id, sum((e ->> 'quantity')::int)::int AS qtd
        FROM orders, jsonb_array_elements(orders.items) AS e
        WHERE status = 'approved'
          AND (${ed.inicio}::timestamptz IS NULL OR created_at >= ${ed.inicio}::timestamptz)
          AND (${ed.fim}::timestamptz IS NULL OR created_at < ${ed.fim}::timestamptz)
        GROUP BY 1
    `;
    const mapa = {};
    r.rows.forEach(function (row) { mapa[row.id] = row.qtd; });
    return mapa;
}

function respostaDoProduto(row) {
    return {
        id: Number(row.id), name: row.name, stock: row.stock == null ? null : Number(row.stock),
        available: row.available, active: row.active
    };
}

async function executar(body) {
    const acao = body.action;

    if (acao === 'create') {
        const cat = categoria(body.category);
        const p = {
            name: texto(body.name, 'Nome', 2, 60),
            description: texto(body.description, 'Descrição', 0, 200),
            category: cat,
            price: preco(body.price_cents),
            image: await imagem(body.image, cat),
            stock: estoque(body.stock)
        };
        // Vai para o fim da SUA categoria (não do cardápio inteiro).
        const r = await sql`
            INSERT INTO products (name, description, category, price_cents, image, stock, sort_order)
            VALUES (${p.name}, ${p.description}, ${p.category}, ${p.price}, ${p.image}, ${p.stock},
                    (SELECT COALESCE(max(sort_order), 0) + 10 FROM products WHERE category = ${p.category}))
            RETURNING id, name, stock, available, active
        `;
        console.log('Produto criado:', r.rows[0].id, p.name);
        return respostaDoProduto(r.rows[0]);
    }

    const id = idDe(body.id);
    let r;

    if (acao === 'update') {
        const cat = categoria(body.category);
        const p = {
            name: texto(body.name, 'Nome', 2, 60),
            description: texto(body.description, 'Descrição', 0, 200),
            category: cat,
            price: preco(body.price_cents),
            image: await imagem(body.image, cat)
        };
        // Mudou de categoria? Vai para o fim da nova.
        // (No SET, `category` ainda é o valor antigo.)
        r = await sql`
            UPDATE products
            SET name = ${p.name}, description = ${p.description},
                sort_order = CASE WHEN category = ${p.category} THEN sort_order
                                  ELSE (SELECT COALESCE(max(sort_order), 0) + 10 FROM products WHERE category = ${p.category})
                             END,
                category = ${p.category},
                price_cents = ${p.price}, image = ${p.image}, updated_at = now()
            WHERE id = ${id}
            RETURNING id, name, stock, available, active
        `;
    } else if (acao === 'move') {
        // Sobe ou desce uma posição DENTRO da categoria, trocando de
        // lugar com o vizinho do cardápio. Renumera a categoria (10,
        // 20, 30...) no mesmo comando, então empates antigos somem.
        const delta = body.direction === 'up' ? -1 : body.direction === 'down' ? 1 : 0;
        if (!delta) throw new Invalido('Direção inválida.');
        r = await sql`
            WITH alvo AS (
                SELECT category FROM products WHERE id = ${id} AND active
            ),
            cat AS (
                SELECT p.id, row_number() OVER (ORDER BY p.sort_order, p.id)::int AS pos
                FROM products p, alvo
                WHERE p.category = alvo.category AND p.active
            ),
            eu AS (SELECT pos FROM cat WHERE id = ${id}),
            vizinho AS (SELECT cat.id FROM cat, eu WHERE cat.pos = eu.pos + ${delta}::int),
            nova AS (
                SELECT cat.id,
                       (CASE WHEN cat.id = ${id} THEN eu.pos + ${delta}::int
                             WHEN cat.id = (SELECT id FROM vizinho) THEN eu.pos
                             ELSE cat.pos END) * 10 AS ordem
                FROM cat, eu
                WHERE EXISTS (SELECT 1 FROM vizinho)
            )
            UPDATE products p
            SET sort_order = nova.ordem,
                updated_at = CASE WHEN p.id = ${id} THEN now() ELSE p.updated_at END
            FROM nova
            WHERE p.id = nova.id
            RETURNING p.id, p.name, p.stock, p.available, p.active
        `;
        // Já está na ponta (ou fora do cardápio): nada a mover, não é erro.
        if (r.rows.length === 0) {
            const existe = await sql`SELECT id, name, stock, available, active FROM products WHERE id = ${id}`;
            if (existe.rows.length === 0) throw new Invalido('Produto não encontrado.', 404);
            return respostaDoProduto(existe.rows[0]);
        }
        const meu = r.rows.find(function (row) { return Number(row.id) === id; });
        return respostaDoProduto(meu);
    } else if (acao === 'set_stock') {
        const s = estoque(body.stock);
        r = await sql`
            UPDATE products SET stock = ${s}, updated_at = now()
            WHERE id = ${id}
            RETURNING id, name, stock, available, active
        `;
    } else if (acao === 'add_stock') {
        const n = Number(body.amount);
        if (!Number.isInteger(n) || n === 0 || Math.abs(n) > MAX_ESTOQUE) {
            throw new Invalido('Quantidade inválida.');
        }
        // Atômico: soma no banco, não sobrescreve uma baixa que
        // um pagamento tenha feito no mesmo instante.
        r = await sql`
            UPDATE products
            SET stock = LEAST(GREATEST(COALESCE(stock, 0) + ${n}, 0), ${MAX_ESTOQUE}),
                updated_at = now()
            WHERE id = ${id}
            RETURNING id, name, stock, available, active
        `;
    } else if (acao === 'set_available') {
        if (typeof body.available !== 'boolean') throw new Invalido('Estado inválido.');
        r = await sql`
            UPDATE products SET available = ${body.available}, updated_at = now()
            WHERE id = ${id}
            RETURNING id, name, stock, available, active
        `;
    } else if (acao === 'set_active') {
        if (typeof body.active !== 'boolean') throw new Invalido('Estado inválido.');
        r = await sql`
            UPDATE products SET active = ${body.active}, updated_at = now()
            WHERE id = ${id}
            RETURNING id, name, stock, available, active
        `;
    } else {
        throw new Invalido('Ação inválida.');
    }

    if (r.rows.length === 0) {
        throw new Invalido('Produto não encontrado.', 404);
    }
    console.log('Produto', id, acao, JSON.stringify(respostaDoProduto(r.rows[0])));
    return respostaDoProduto(r.rows[0]);
}

module.exports = async (req, res) => {
    const denied = checkAdminAuth(req);
    if (denied) {
        return res.status(denied.status).json({ error: denied.error });
    }

    res.setHeader('Cache-Control', 'no-store, max-age=0');

    try {
        if (req.method === 'GET') {
            const info = await carregarEdicoes();
            const edicao = info.edicoes.find(function (e) { return e.chave === info.atual; });
            const [produtos, vendidos] = await Promise.all([
                listarProdutos({ incluirForaDoCardapio: true }),
                vendidosNaEdicao(edicao)
            ]);

            const itens = produtos.map(function (p) {
                return Object.assign({}, p, {
                    a_venda: aVenda(p),
                    vendidos: vendidos[p.id] || 0
                });
            });

            return res.status(200).json({
                itens: itens,
                esgotados: itens.filter(function (i) { return i.active && !i.a_venda; }).length,
                edicao: { chave: edicao.chave, rotulo: edicao.rotulo },
                categorias: CATEGORIAS,
                imagens: IMAGENS
            });
        }

        if (req.method === 'POST') {
            const body = req.body && typeof req.body === 'object' ? req.body : {};
            const produto = await executar(body);
            return res.status(200).json({ ok: true, produto: produto });
        }

        res.setHeader('Allow', 'GET, POST');
        return res.status(405).json({ error: 'Método não permitido.' });
    } catch (err) {
        if (err instanceof Invalido) {
            return res.status(err.status || 400).json({ error: err.message });
        }
        if (err && err.code === '42P01') {
            return res.status(503).json({ error: 'Rode a migração 004 no banco antes de usar o estoque.' });
        }
        console.error('Erro em admin-products:', err);
        return res.status(500).json({ error: 'Erro ao salvar o produto.' });
    }
};
