'use strict';

// ─────────────────────────────────────────────────────────────
//  Catálogo (tabela `products`) — FONTE DE VERDADE DOS PREÇOS
//
//  Todo cálculo de total no servidor sai daqui. O navegador manda
//  só id e quantidade; preço vindo de fora é sempre ignorado.
//
//  Um produto está À VENDA quando:
//    active (no cardápio) && available (não foi esgotado na mão)
//    && (stock é NULL || stock > 0)
// ─────────────────────────────────────────────────────────────
const { sql } = require('@vercel/postgres');
const { PRODUTOS_PADRAO } = require('./_menu');

const CATEGORIAS = ['hamburguer', 'acompanhamento', 'cookie'];

// Fotos que já vêm com o site. Além delas, só são aceitas as fotos
// enviadas pelo painel (fotoValida, abaixo). O campo vira <img src>
// no site, então nunca aceita um caminho qualquer.
const IMAGENS = [
    'IMGS/Hamburguer sendo mostrado.jpg',
    'IMGS/Batata.jpg',
    'IMGS/BatataRefrigerante.jpg',
    'IMGS/Refrigerante.jpg',
    'IMGS/Guarana.jpg',
    'IMGS/Chocochip.jpeg',
    'IMGS/Duplochoco.jpeg',
    'IMGS/Nutela.jpeg',
    'IMGS/Cookie-Limão-Frutas-vermelhas.jpeg',
    'IMGS/Redvelvet.jpeg',
    'IMGS/ICON.png'
];

const IMAGEM_PADRAO = {
    hamburguer: 'IMGS/Hamburguer sendo mostrado.jpg',
    acompanhamento: 'IMGS/Batata.jpg',
    cookie: 'IMGS/Chocochip.jpeg'
};

function deLinha(r) {
    return {
        id: Number(r.id),
        name: r.name,
        description: r.description || '',
        category: r.category,
        price_cents: Number(r.price_cents),
        image: r.image || IMAGEM_PADRAO[r.category] || null,
        available: r.available !== false,
        stock: r.stock == null ? null : Number(r.stock),
        active: r.active !== false,
        sort_order: Number(r.sort_order || 0),
        updated_at: r.updated_at || null
    };
}

function aVenda(p) {
    return p.active && p.available && (p.stock == null || p.stock > 0);
}

// Plano B enquanto a migração 004 não roda: vende o cardápio padrão.
function padrao() {
    return PRODUTOS_PADRAO.map(function (p) {
        return deLinha({
            id: p.id, name: p.name, description: p.description, category: p.category,
            price_cents: p.priceCents, image: p.image, available: true, stock: null,
            active: true, sort_order: p.id * 10
        });
    });
}

// Lista o catálogo. Por padrão só o que está no cardápio (active).
async function listarProdutos(opts) {
    const todos = !!(opts && opts.incluirForaDoCardapio);
    let linhas;
    try {
        const r = await sql`
            SELECT id, name, description, category, price_cents, image,
                   available, stock, active, sort_order, updated_at
            FROM products
            ORDER BY CASE category
                         WHEN 'hamburguer' THEN 1
                         WHEN 'acompanhamento' THEN 2
                         WHEN 'cookie' THEN 3
                         ELSE 9
                     END,
                     sort_order, id
        `;
        linhas = r.rows.map(deLinha);
    } catch (err) {
        if (err && err.code === '42P01') { // undefined_table
            console.error('Tabela products não existe — rode migrations/004_estoque_observacoes.sql');
            linhas = padrao();
        } else {
            throw err;
        }
    }
    return todos ? linhas : linhas.filter(function (p) { return p.active; });
}

// Mapa id -> produto (inclui os fora do cardápio, para pedidos antigos).
async function mapaDeProdutos() {
    const lista = await listarProdutos({ incluirForaDoCardapio: true });
    const mapa = new Map();
    lista.forEach(function (p) { mapa.set(p.id, p); });
    return mapa;
}

// Foto enviada pelo painel (migração 006).
const FOTO_ENVIADA_RE = /^api\/product-image\?id=([1-9]\d{0,9})$/;

// A foto é aceitável? Lista fechada, ou uma foto enviada que existe.
async function fotoValida(caminho) {
    if (IMAGENS.indexOf(caminho) !== -1) return true;
    const m = FOTO_ENVIADA_RE.exec(String(caminho || ''));
    if (!m) return false;
    try {
        const r = await sql`SELECT 1 FROM product_images WHERE id = ${Number(m[1])}`;
        return r.rows.length === 1;
    } catch (err) {
        if (err && err.code === '42P01') return false;
        throw err;
    }
}

module.exports = { CATEGORIAS, IMAGENS, IMAGEM_PADRAO, listarProdutos, mapaDeProdutos, aVenda, fotoValida };
