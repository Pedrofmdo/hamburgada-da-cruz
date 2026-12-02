'use strict';

// ─────────────────────────────────────────────────────────────
//  Testes das APIs contra um Postgres DE TESTE.
//
//  Uso:
//    TEST_DATABASE_URL=postgres://user@localhost:5432/hamb_test npm test
//
//  ATENÇÃO: o banco apontado é APAGADO e recriado a cada execução.
//  Nunca aponte para o Neon de produção — por isso o teste só
//  aceita banco em localhost.
//
//  A InfinitePay é simulada (fetch falso): nenhum link real é
//  criado e nenhuma cobrança acontece.
// ─────────────────────────────────────────────────────────────
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..');
const DB_URL = process.env.TEST_DATABASE_URL || '';
const LOCAL = /@(localhost|127\.0\.0\.1)[:/]/.test(DB_URL);
const SENHA = 'senha-de-teste-123';

if (!DB_URL || !LOCAL) {
    test('banco de teste', { skip: 'defina TEST_DATABASE_URL apontando para um Postgres em localhost' }, function () {});
    return;
}

// ── @vercel/postgres → driver pg (mesmo SQL, só muda o transporte) ──
const { Pool } = require('pg');
const pool = new Pool({ connectionString: DB_URL });
const originalLoad = Module._load;
Module._load = function (request) {
    if (request === '@vercel/postgres') {
        return {
            sql: function (strings) {
                const values = Array.prototype.slice.call(arguments, 1);
                let text = '';
                strings.forEach(function (part, i) {
                    text += part;
                    if (i < values.length) text += '$' + (i + 1);
                });
                return pool.query(text, values);
            }
        };
    }
    return originalLoad.apply(this, arguments);
};

process.env.ADMIN_PASSWORD = SENHA;
process.env.INFINITEPAY_HANDLE = 'loja-teste';
process.env.PUBLIC_BASE_URL = 'https://exemplo.test';

// ── InfinitePay falsa ──
const pagos = new Map();       // order_nsu -> { amount, paid_amount, capture_method }
let linksCriados = 0;
global.fetch = async function (url, opts) {
    const body = JSON.parse(opts.body);
    const resposta = function (status, data) {
        return { ok: status < 300, status: status, json: async function () { return data; } };
    };
    if (url.endsWith('/links')) {
        linksCriados++;
        return resposta(200, { url: 'https://checkout.infinitepay.io/loja-teste?lenc=' + body.order_nsu });
    }
    if (url.endsWith('/payment_check')) {
        // Atraso como o da rede real: deixa webhooks simultâneos
        // passarem juntos pela checagem antes de qualquer UPDATE.
        await new Promise(function (r) { setTimeout(r, 40); });
        const p = pagos.get(body.order_nsu);
        if (!p) return resposta(200, { success: false });
        return resposta(200, Object.assign({ success: true, paid: true, installments: 1 }, p));
    }
    throw new Error('URL inesperada no teste: ' + url);
};

function handler(nome) { return require(path.join(ROOT, 'api', nome + '.js')); }

// Chama um handler como a Vercel chamaria.
async function chamar(nome, opts) {
    opts = opts || {};
    const headers = Object.assign({ host: 'exemplo.test' }, opts.headers || {});
    if (opts.admin) headers['x-admin-password'] = SENHA;
    const req = { method: opts.method || (opts.body ? 'POST' : 'GET'), headers: headers, body: opts.body, query: opts.query || {} };
    const res = {
        statusCode: 200, headers: {}, corpo: undefined,
        setHeader: function (k, v) { this.headers[k.toLowerCase()] = v; },
        status: function (c) { this.statusCode = c; return this; },
        json: function (o) { this.corpo = o; return this; },
        end: function (b) { this.bruto = b; return this; }
    };
    await handler(nome)(req, res);
    return { status: res.statusCode, body: res.corpo, headers: res.headers, bruto: res.bruto };
}

const q = function (text, params) { return pool.query(text, params); };

async function recriarBanco() {
    await q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    const arquivos = ['schema.sql', 'migrations/001_infinitepay.sql', 'migrations/002_preparo.sql',
        'migrations/003_disponibilidade.sql', 'migrations/004_estoque_observacoes.sql',
        'migrations/005_datas_hamburgada.sql', 'migrations/006_fotos_produtos.sql', 'migrations/007_inicio_contagem.sql'];
    for (const f of arquivos) {
        await q(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    }
}

const CLIENTE = { name: 'Maria Teste', phone: '(83) 99999-0000', fulfillment: 'pickup' };

async function novoPedido(items, extra) {
    return chamar('create-order', { body: Object.assign({ items: items, customer: CLIENTE }, extra || {}) });
}

async function pagar(orderId, valor, metodo) {
    pagos.set(orderId, { amount: valor, paid_amount: valor, capture_method: metodo || 'pix' });
    return chamar('infinitepay-webhook', {
        body: { order_nsu: orderId, transaction_nsu: 'tx-' + orderId, invoice_slug: 'slug-' + orderId, receipt_url: 'https://recibo.test/1' }
    });
}

async function estoqueDe(id) {
    const r = await q('SELECT stock FROM products WHERE id = $1', [id]);
    return r.rows[0].stock;
}

test.before(async function () {
    await recriarBanco();
    // Abre várias conexões já: sem isso, testes "simultâneos" ficam
    // em fila esperando conexão e não testam concorrência de verdade.
    await Promise.all([1, 2, 3, 4, 5, 6].map(function () { return q('SELECT pg_sleep(0.05)'); }));
});
test.after(async function () { await pool.end(); });

// ══════════════════ Migração ══════════════════

test('migração 004 é idempotente e semeia os 13 itens com a descrição nova', async function () {
    await q(fs.readFileSync(path.join(ROOT, 'migrations/004_estoque_observacoes.sql'), 'utf8'));
    const r = await q('SELECT count(*)::int AS n FROM products');
    assert.equal(r.rows[0].n, 13);
    const burger = await q('SELECT description FROM products WHERE id = 1');
    assert.equal(burger.rows[0].description, 'Pão, hambúrguer 100g, 2 queijos e molho da casa');
    assert.doesNotMatch(burger.rows[0].description, /alface|tomate/i);
});

// ══════════════════ Cardápio público ══════════════════

test('GET /api/menu não expõe estoque nem itens fora do cardápio', async function () {
    await q('UPDATE products SET stock = 7 WHERE id = 4');
    await q('UPDATE products SET active = false WHERE id = 13');
    const r = await chamar('menu');
    assert.equal(r.status, 200);
    assert.equal(r.headers['cache-control'], 'no-store, max-age=0');
    assert.ok(r.body.itens.every(function (i) { return !('stock' in i) && !('active' in i); }));
    assert.ok(!r.body.itens.some(function (i) { return i.id === 13; }));
    await q('UPDATE products SET stock = NULL WHERE id = 4');
    await q('UPDATE products SET active = true WHERE id = 13');
});

// ══════════════════ Criação de pedido ══════════════════

test('preço mandado pelo navegador é ignorado', async function () {
    const r = await novoPedido([{ id: 1, quantity: 2, price: 1, unit_price_cents: 1 }]);
    assert.equal(r.status, 200);
    const o = await q('SELECT total_cents FROM orders WHERE id = $1', [r.body.order_id]);
    assert.equal(o.rows[0].total_cents, 3600);
});

test('preço novo do painel vale no próximo pedido', async function () {
    await q('UPDATE products SET price_cents = 2500 WHERE id = 2');
    const r = await novoPedido([{ id: 2, quantity: 1 }]);
    assert.equal(r.body.total_formatted, 'R$ 25,00');
    await q('UPDATE products SET price_cents = 2000 WHERE id = 2');
});

test('observação é salva limpa; acima de 300 caracteres é recusada', async function () {
    const texto = '  sem molho‮\u0007   por favor\r\n\r\n\r\n\r\nobrigada  ';
    const r = await novoPedido([{ id: 1, quantity: 1 }], { notes: texto });
    assert.equal(r.status, 200);
    const o = await q('SELECT notes FROM orders WHERE id = $1', [r.body.order_id]);
    assert.equal(o.rows[0].notes, 'sem molho por favor\n\nobrigada');

    const vazio = await novoPedido([{ id: 1, quantity: 1 }], { notes: '   ' });
    const ov = await q('SELECT notes FROM orders WHERE id = $1', [vazio.body.order_id]);
    assert.equal(ov.rows[0].notes, null);

    const longo = await novoPedido([{ id: 1, quantity: 1 }], { notes: 'x'.repeat(301) });
    assert.equal(longo.status, 400);

    const naoTexto = await novoPedido([{ id: 1, quantity: 1 }], { notes: { $gt: '' } });
    assert.equal(naoTexto.status, 200);
});

test('observação com HTML e SQL é guardada como texto, sem executar', async function () {
    const malicioso = "<img src=x onerror=alert(1)>'); DROP TABLE orders; --";
    const r = await novoPedido([{ id: 1, quantity: 1 }], { notes: malicioso });
    assert.equal(r.status, 200);
    const o = await q('SELECT notes FROM orders WHERE id = $1', [r.body.order_id]);
    assert.equal(o.rows[0].notes, malicioso);
    const ainda = await q("SELECT to_regclass('orders') AS t");
    assert.equal(ainda.rows[0].t, 'orders');
});

test('entradas inválidas são recusadas com 400', async function () {
    const casos = [
        [[{ id: 999, quantity: 1 }], 'item inexistente'],
        [[{ id: '1 OR 1=1', quantity: 1 }], 'id com SQL'],
        [[{ id: 1, quantity: 0 }], 'quantidade zero'],
        [[{ id: 1, quantity: 51 }], 'quantidade acima do máximo'],
        [[{ id: 1, quantity: 1.5 }], 'quantidade fracionada'],
        [[{ id: 1, quantity: -3 }], 'quantidade negativa'],
        [[], 'carrinho vazio'],
        [Array.from({ length: 101 }, function () { return { id: 1, quantity: 1 }; }), 'carrinho gigante']
    ];
    for (const [items, nome] of casos) {
        const r = await novoPedido(items);
        assert.equal(r.status, 400, nome);
    }
    const semNome = await chamar('create-order', { body: { items: [{ id: 1, quantity: 1 }], customer: { phone: '83999990000' } } });
    assert.equal(semNome.status, 400);
    const emailRuim = await chamar('create-order', { body: { items: [{ id: 1, quantity: 1 }], customer: Object.assign({}, CLIENTE, { email: 'a@b' }) } });
    assert.equal(emailRuim.status, 400);
});

test('linhas repetidas somam e não passam do limite por item', async function () {
    const r = await novoPedido([{ id: 1, quantity: 30 }, { id: 1, quantity: 30 }]);
    assert.equal(r.status, 400);
});

test('item esgotado na mão ou fora do cardápio não vende', async function () {
    await q('UPDATE products SET available = false WHERE id = 9');
    let r = await novoPedido([{ id: 9, quantity: 1 }]);
    assert.equal(r.status, 409);
    assert.match(r.body.error, /Acabou: Cookie Chocochip/);
    await q('UPDATE products SET available = true WHERE id = 9');

    await q('UPDATE products SET active = false WHERE id = 9');
    r = await novoPedido([{ id: 9, quantity: 1 }]);
    assert.equal(r.status, 400);
    await q('UPDATE products SET active = true WHERE id = 9');
});

test('estoque insuficiente é recusado, inclusive somando linhas repetidas', async function () {
    await q('UPDATE products SET stock = 3 WHERE id = 5');
    let r = await novoPedido([{ id: 5, quantity: 4 }]);
    assert.equal(r.status, 409);
    assert.match(r.body.error, /restam 3/);
    r = await novoPedido([{ id: 5, quantity: 2 }, { id: 5, quantity: 2 }]);
    assert.equal(r.status, 409);
    r = await novoPedido([{ id: 5, quantity: 3 }]);
    assert.equal(r.status, 200);

    await q('UPDATE products SET stock = 0 WHERE id = 5');
    r = await novoPedido([{ id: 5, quantity: 1 }]);
    assert.equal(r.status, 409);
    const menu = await chamar('menu');
    assert.equal(menu.body.itens.find(function (i) { return i.id === 5; }).sold_out, true);
    await q('UPDATE products SET stock = NULL WHERE id = 5');
});

// ══════════════════ Webhook e baixa de estoque ══════════════════

test('webhook forjado não aprova nem mexe no estoque', async function () {
    await q('UPDATE products SET stock = 10 WHERE id = 6');
    const r = await novoPedido([{ id: 6, quantity: 2 }]);
    const w = await chamar('infinitepay-webhook', { body: { order_nsu: r.body.order_id, transaction_nsu: 'x', invoice_slug: 'y' } });
    assert.equal(w.status, 400);
    const o = await q('SELECT status FROM orders WHERE id = $1', [r.body.order_id]);
    assert.equal(o.rows[0].status, 'pending');
    assert.equal(await estoqueDe(6), 10);
});

test('pagamento confirmado aprova e baixa o estoque uma vez só', async function () {
    await q('UPDATE products SET stock = 10 WHERE id = 7');
    const r = await novoPedido([{ id: 7, quantity: 3 }, { id: 1, quantity: 1 }]);
    const w1 = await pagar(r.body.order_id, 4200);
    assert.equal(w1.status, 200);
    assert.equal(await estoqueDe(7), 7);
    assert.equal(await estoqueDe(1), null, 'item sem controle continua sem controle');

    // A InfinitePay reenvia: não pode baixar de novo.
    const w2 = await pagar(r.body.order_id, 4200);
    assert.equal(w2.status, 200);
    assert.equal(await estoqueDe(7), 7);
});

test('dois webhooks ao mesmo tempo baixam o estoque uma vez só', async function () {
    await q('UPDATE products SET stock = 20 WHERE id = 8');
    const r = await novoPedido([{ id: 8, quantity: 5 }]);
    pagos.set(r.body.order_id, { amount: 4000, paid_amount: 4000, capture_method: 'credit_card' });
    const corpo = { order_nsu: r.body.order_id, transaction_nsu: 't', invoice_slug: 's' };
    const res = await Promise.all([1, 2, 3, 4].map(function () { return chamar('infinitepay-webhook', { body: corpo }); }));
    assert.ok(res.every(function (x) { return x.status === 200; }));
    assert.equal(await estoqueDe(8), 15);
});

test('estoque nunca fica negativo', async function () {
    await q('UPDATE products SET stock = 4 WHERE id = 3');
    const r = await novoPedido([{ id: 3, quantity: 4 }]);
    await q('UPDATE products SET stock = 1 WHERE id = 3'); // alguém mexeu no meio
    await pagar(r.body.order_id, 6000);
    assert.equal(await estoqueDe(3), 0);
});

test('valor pago menor que o pedido não aprova', async function () {
    const r = await novoPedido([{ id: 1, quantity: 1 }]);
    pagos.set(r.body.order_id, { amount: 100, paid_amount: 100, capture_method: 'pix' });
    const w = await chamar('infinitepay-webhook', { body: { order_nsu: r.body.order_id } });
    assert.equal(w.status, 200);
    const o = await q('SELECT status FROM orders WHERE id = $1', [r.body.order_id]);
    assert.equal(o.rows[0].status, 'pending');
});

test('webhook com order_nsu que não é UUID é ignorado sem erro 500', async function () {
    for (const lixo of ["1'; DROP TABLE orders; --", 'abc', 123, null]) {
        const w = await chamar('infinitepay-webhook', { body: { order_nsu: lixo } });
        assert.equal(w.status, 200);
    }
});

// ══════════════════ Painel: autenticação ══════════════════

test('rotas do painel exigem a senha certa', async function () {
    const rotas = [
        ['admin-orders', 'GET', undefined],
        ['admin-products', 'GET', undefined],
        ['admin-products', 'POST', { action: 'set_stock', id: 1, stock: 0 }],
        ['admin-update-order', 'POST', { id: '00000000-0000-0000-0000-000000000000', prep_status: 'delivered' }],
        ['admin-cancel-order', 'POST', { todos_antigos: true }],
        ['admin-events', 'GET', undefined],
        ['admin-events', 'POST', { action: 'create', data: '2030-01-01' }],
        ['admin-upload-image', 'POST', { data: 'data:image/jpeg;base64,/9j/4AAQ' }],
        ['admin-products', 'POST', { action: 'move', id: 2, direction: 'up' }]
    ];
    for (const [nome, metodo, body] of rotas) {
        const sem = await chamar(nome, { method: metodo, body: body });
        assert.equal(sem.status, 401, nome + ' sem senha');
        const errada = await chamar(nome, { method: metodo, body: body, headers: { 'x-admin-password': 'senha-errada' } });
        assert.equal(errada.status, 401, nome + ' senha errada');
    }
    assert.equal(await estoqueDe(1), null, 'nada mudou sem senha');
});

// ══════════════════ Painel: estoque ══════════════════

test('criar produto: aparece no site e pode ser vendido', async function () {
    const r = await chamar('admin-products', {
        admin: true,
        body: { action: 'create', name: '  Suco de Uva ', category: 'acompanhamento', price_cents: 700, description: 'Lata 290ml', stock: 2 }
    });
    assert.equal(r.status, 200);
    const id = r.body.produto.id;
    assert.ok(id > 13);

    const menu = await chamar('menu');
    const item = menu.body.itens.find(function (i) { return i.id === id; });
    assert.equal(item.name, 'Suco de Uva');
    assert.equal(item.image, 'IMGS/Batata.jpg', 'foto padrão da categoria');

    const pedido = await novoPedido([{ id: id, quantity: 2 }]);
    assert.equal(pedido.body.total_formatted, 'R$ 14,00');
    await pagar(pedido.body.order_id, 1400);
    const depois = await chamar('menu');
    assert.equal(depois.body.itens.find(function (i) { return i.id === id; }).sold_out, true, 'zerou → esgotado');
});

test('validação do produto barra dado ruim', async function () {
    const base = { action: 'create', name: 'Teste', category: 'cookie', price_cents: 1000 };
    const ruins = [
        [{ name: 'x' }, 'nome curto'],
        [{ name: 'x'.repeat(61) }, 'nome longo'],
        [{ category: 'bebida' }, 'categoria fora da lista'],
        [{ price_cents: 50 }, 'abaixo de R$ 1'],
        [{ price_cents: 10.5 }, 'preço fracionado'],
        [{ price_cents: '1000; DROP TABLE products' }, 'preço com SQL'],
        [{ image: '../../.env' }, 'caminho para fora'],
        [{ image: 'javascript:alert(1)' }, 'imagem com javascript'],
        [{ image: 'https://malicioso.test/x.png' }, 'imagem externa'],
        [{ stock: -1 }, 'estoque negativo'],
        [{ stock: 'muito' }, 'estoque texto'],
        [{ description: 'd'.repeat(201) }, 'descrição longa']
    ];
    for (const [mudanca, nome] of ruins) {
        const r = await chamar('admin-products', { admin: true, body: Object.assign({}, base, mudanca) });
        assert.equal(r.status, 400, nome);
    }
    const acao = await chamar('admin-products', { admin: true, body: { action: 'drop' } });
    assert.equal(acao.status, 400);
    const inexistente = await chamar('admin-products', { admin: true, body: { action: 'set_stock', id: 99999, stock: 1 } });
    assert.equal(inexistente.status, 404);
});

test('nome com SQL é guardado literalmente', async function () {
    const nome = "Bolo'); DELETE FROM products; --";
    const r = await chamar('admin-products', { admin: true, body: { action: 'create', name: nome, category: 'cookie', price_cents: 900 } });
    assert.equal(r.status, 200);
    const c = await q('SELECT count(*)::int AS n FROM products');
    assert.ok(c.rows[0].n > 13);
    assert.equal(r.body.produto.name, nome);
});

test('repor soma, definir troca, sem controle limpa', async function () {
    await q('UPDATE products SET stock = 2 WHERE id = 11');
    let r = await chamar('admin-products', { admin: true, body: { action: 'add_stock', id: 11, amount: 10 } });
    assert.equal(r.body.produto.stock, 12);
    r = await chamar('admin-products', { admin: true, body: { action: 'set_stock', id: 11, stock: 4 } });
    assert.equal(r.body.produto.stock, 4);
    r = await chamar('admin-products', { admin: true, body: { action: 'set_stock', id: 11, stock: null } });
    assert.equal(r.body.produto.stock, null);
    r = await chamar('admin-products', { admin: true, body: { action: 'add_stock', id: 11, amount: 0 } });
    assert.equal(r.status, 400);
});

test('repor em paralelo não perde nenhuma soma', async function () {
    await q('UPDATE products SET stock = 0 WHERE id = 12');
    await Promise.all(Array.from({ length: 10 }, function () {
        return chamar('admin-products', { admin: true, body: { action: 'add_stock', id: 12, amount: 1 } });
    }));
    assert.equal(await estoqueDe(12), 10);
    await q('UPDATE products SET stock = NULL WHERE id = 12');
});

test('editar e esgotar pelo painel refletem no site', async function () {
    let r = await chamar('admin-products', {
        admin: true,
        body: { action: 'update', id: 10, name: 'Cookie Duplo Chocolate', category: 'cookie', price_cents: 1900, description: 'Novo', image: 'IMGS/Duplochoco.jpeg' }
    });
    assert.equal(r.status, 200);
    r = await chamar('admin-products', { admin: true, body: { action: 'set_available', id: 10, available: false } });
    assert.equal(r.body.produto.available, false);
    const menu = await chamar('menu');
    const item = menu.body.itens.find(function (i) { return i.id === 10; });
    assert.equal(item.name, 'Cookie Duplo Chocolate');
    assert.equal(item.price_cents, 1900);
    assert.equal(item.sold_out, true);
    const lista = await chamar('admin-products', { admin: true });
    assert.ok(lista.body.esgotados >= 1);
    assert.ok(typeof lista.body.itens[0].vendidos === 'number');
});

// ══════════════════ Painel: pedidos e filtros ══════════════════

test('filtros de pedido: busca, cancelados, pagamento, local e ordem', async function () {
    await q('DELETE FROM orders');
    const a = await chamar('create-order', { body: { items: [{ id: 1, quantity: 1 }], customer: { name: 'Ana Souza', phone: '83988887777', fulfillment: 'dinein' }, notes: 'sem molho' } });
    const b = await chamar('create-order', { body: { items: [{ id: 2, quantity: 1 }], customer: { name: 'Bruno 100%', phone: '83911112222', fulfillment: 'pickup' } } });
    const c = await chamar('create-order', { body: { items: [{ id: 4, quantity: 1 }], customer: { name: 'Carla', phone: '83933334444' } } });
    await q("UPDATE orders SET created_at = now() - interval '3 minutes' WHERE id = $1", [a.body.order_id]);
    await pagar(a.body.order_id, 1800, 'pix');
    await pagar(b.body.order_id, 2000, 'credit_card');
    await q("UPDATE orders SET status = 'rejected' WHERE id = $1", [c.body.order_id]);

    const ver = async function (query) {
        const r = await chamar('admin-orders', { admin: true, query: Object.assign({ periodo: 'all' }, query) });
        assert.equal(r.status, 200);
        return r.body;
    };

    let d = await ver({ status: 'queue' });
    assert.deepEqual(d.orders.map(function (o) { return o.customer_name; }), ['Ana Souza', 'Bruno 100%'], 'cozinha: mais antigo primeiro');
    assert.equal(d.orders[0].notes, 'sem molho');
    assert.equal(d.summary.canceled_orders, 1);
    assert.equal(d.summary.pix_orders, 1);

    d = await ver({ status: 'queue', ordem: 'recentes' });
    assert.equal(d.orders[0].customer_name, 'Bruno 100%');

    d = await ver({ status: 'canceled' });
    assert.deepEqual(d.orders.map(function (o) { return o.customer_name; }), ['Carla']);

    d = await ver({ status: 'all', q: 'ana' });
    assert.deepEqual(d.orders.map(function (o) { return o.customer_name; }), ['Ana Souza']);

    d = await ver({ status: 'all', q: '1111' });
    assert.deepEqual(d.orders.map(function (o) { return o.customer_name; }), ['Bruno 100%'], 'busca por telefone');

    d = await ver({ status: 'all', q: a.body.order_id.slice(0, 8) });
    assert.equal(d.orders.length, 1, 'busca pelo nº do pedido');

    d = await ver({ status: 'all', q: '%' });
    assert.deepEqual(d.orders.map(function (o) { return o.customer_name; }), ['Bruno 100%'], '% é literal, não curinga');

    d = await ver({ status: 'all', q: "' OR 1=1 --" });
    assert.equal(d.orders.length, 0);

    d = await ver({ status: 'all', pagamento: 'pix' });
    assert.deepEqual(d.orders.map(function (o) { return o.customer_name; }), ['Ana Souza']);

    d = await ver({ status: 'all', local: 'pickup' });
    assert.deepEqual(d.orders.map(function (o) { return o.customer_name; }), ['Bruno 100%']);

    // Valores fora da lista caem no padrão, sem erro.
    const lixo = await chamar('admin-orders', { admin: true, query: { periodo: "ed:2026-13'; --", status: 'x', pagamento: 'y', ordem: 'z' } });
    assert.equal(lixo.status, 200);
    assert.equal(lixo.body.periodo, 'ed:' + lixo.body.edicao_atual, 'cai na edição atual');
});

// ══════════════════ Datas da Hamburgada ══════════════════

const { textoDeDia, diaEmBrasilia, maisDias } = require(path.join(ROOT, 'api', '_eventos.js'));
const HOJE = diaEmBrasilia(new Date());
function daqui(n) { return textoDeDia(maisDias(HOJE, n)); }

function eventos(body) {
    return chamar('admin-events', { admin: true, body: body });
}
function codigos(r) { return (r.body.avisos || []).map(function (a) { return a.codigo; }).sort(); }

test('datas: validação de formato, ordem e ação', async function () {
    await q('DELETE FROM events');
    for (const ruim of ['2026-02-30', '28/12/2026', "2026-12-28'; DROP TABLE events; --", '', '1999-01-01']) {
        const r = await eventos({ action: 'create', data: ruim, confirmar: true });
        assert.equal(r.status, 400, String(ruim));
    }
    assert.equal((await eventos({ action: 'create', data: daqui(20) })).status, 200);
    assert.equal((await eventos({ action: 'create', data: daqui(10), confirmar: true })).status, 400, 'antes da última');
    assert.equal((await eventos({ action: 'create', data: daqui(20), confirmar: true })).status, 400, 'mesma data');
    assert.equal((await eventos({ action: 'truncate' })).status, 400);
});

test('primeira Hamburgada conta os pedidos da semana, não só os do dia em que foi marcada', async function () {
    await q('DELETE FROM events');
    await q('DELETE FROM orders');
    // 8 pedidos nos últimos 7 dias (o caso do print).
    for (let i = 0; i < 8; i++) {
        const p = await novoPedido([{ id: 1, quantity: 1 }]);
        await q("UPDATE orders SET created_at = now() - ($2 || ' days')::interval WHERE id = $1", [p.body.order_id, String(i % 7)]);
    }
    // Contando desde 8 dias atrás, a prévia mostra os 8.
    const previa = await eventos({ action: 'preview', data: daqui(3), inicio: daqui(-8) });
    assert.equal(previa.status, 200);
    assert.equal(previa.body.resumo.pedidos, 8);
    assert.equal(previa.body.resumo.primeira, true);

    // Sem informar o início, usa o padrão; o que ficar de fora vira aviso.
    const padrao = await eventos({ action: 'preview', data: daqui(3) });
    const fora = 8 - padrao.body.resumo.pedidos;
    assert.equal(codigos(padrao).includes('pedidos_antes'), fora > 0, 'avisa quando sobra pedido antes do início');

    const r = await eventos({ action: 'create', data: daqui(3), inicio: daqui(-8) });
    assert.equal(r.status, 200, 'data a 3 dias, sem anterior: nada a confirmar');
    const lista = await chamar('admin-orders', { admin: true, query: { status: 'all' } });
    assert.equal(lista.body.orders.length, 8, 'os 8 pedidos estão na Hamburgada atual');
});

test('avisos exigem confirmação: colada na anterior, longe demais, já passou', async function () {
    await q('DELETE FROM events');
    await eventos({ action: 'create', data: daqui(-3), confirmar: true });

    let r = await eventos({ action: 'create', data: daqui(4) }); // 7 dias depois da anterior
    assert.equal(r.status, 409);
    assert.equal(r.body.precisa_confirmar, true);
    assert.ok(codigos(r).includes('perto_da_anterior'));
    assert.ok(typeof r.body.resumo.pedidos === 'number');

    r = await eventos({ action: 'create', data: daqui(90) });
    assert.equal(r.status, 409);
    assert.ok(codigos(r).includes('longe'));

    r = await eventos({ action: 'preview', data: daqui(-1) });
    assert.ok(codigos(r).includes('ja_passou'));

    // Data normal (a 25 dias da anterior): passa direto.
    r = await eventos({ action: 'create', data: daqui(22) });
    assert.equal(r.status, 200);
});

test('"contar a partir de" só na primeira e com limites', async function () {
    await q('DELETE FROM events');
    assert.equal((await eventos({ action: 'create', data: daqui(5), inicio: daqui(6) })).status, 400, 'início depois da data');
    assert.equal((await eventos({ action: 'create', data: daqui(5), inicio: daqui(-200) })).status, 400, 'início longe demais');
    const ok = await eventos({ action: 'create', data: daqui(5), inicio: daqui(-10) });
    assert.equal(ok.status, 200);
    const seg = await eventos({ action: 'create', data: daqui(40), inicio: daqui(10), confirmar: true });
    assert.equal(seg.status, 400, 'segunda Hamburgada não tem início próprio');
    // Mudar o início da primeira pelo update.
    const up = await eventos({ action: 'update', id: ok.body.id, data: daqui(5), inicio: daqui(-20) });
    assert.equal(up.status, 200);
    const ed = up.body.edicoes.find(function (e) { return e.id === ok.body.id; });
    assert.equal(ed.inicio_dia, daqui(-20));
});

test('adiantar a data avisa quantos pedidos saem; adiar e desmarcar não apagam pedido', async function () {
    await q('DELETE FROM events');
    await q('DELETE FROM orders');
    const m = await eventos({ action: 'create', data: daqui(10), inicio: daqui(-5) });
    const p = await novoPedido([{ id: 1, quantity: 1 }]);
    await q("UPDATE orders SET created_at = now() + interval '2 days' WHERE id = $1", [p.body.order_id]);

    // Adiantar para amanhã tira o pedido de daqui a 2 dias.
    let r = await eventos({ action: 'update', id: m.body.id, data: daqui(1) });
    assert.equal(r.status, 409);
    assert.ok(codigos(r).includes('pedidos_saem'));
    r = await eventos({ action: 'update', id: m.body.id, data: daqui(1), confirmar: true });
    assert.equal(r.status, 200);

    // Adiar (para depois) não tira ninguém: passa direto.
    r = await eventos({ action: 'update', id: m.body.id, data: daqui(12) });
    assert.equal(r.status, 200);

    const naoUltima = await eventos({ action: 'create', data: daqui(40), confirmar: true });
    assert.equal((await eventos({ action: 'delete', id: m.body.id })).status, 409, 'só a última pode ser desmarcada');
    assert.equal((await eventos({ action: 'delete', id: naoUltima.body.id })).status, 200);
    const total = await q('SELECT count(*)::int AS n FROM orders');
    assert.equal(total.rows[0].n, 1);

    const est = await chamar('admin-products', { admin: true });
    assert.equal(est.body.edicao.chave, String(m.body.id), 'estoque conta vendidos da Hamburgada atual');
});

// ══════════════════ Fotos enviadas ══════════════════

const JPEG = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(200, 7), Buffer.from([0xFF, 0xD9])]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(100, 1)]);

async function enviarFoto(data) {
    return chamar('admin-upload-image', { admin: true, body: { data: data } });
}

test('envio de foto: aceita JPEG/PNG e serve com cache e nosniff', async function () {
    const r = await enviarFoto('data:image/jpeg;base64,' + JPEG.toString('base64'));
    assert.equal(r.status, 200);
    assert.match(r.body.image, /^api\/product-image\?id=\d+$/);

    const img = await chamar('product-image', { query: { id: String(r.body.id) } });
    assert.equal(img.status, 200);
    assert.equal(img.headers['content-type'], 'image/jpeg');
    assert.equal(img.headers['x-content-type-options'], 'nosniff');
    assert.match(img.headers['cache-control'], /immutable/);
    assert.ok(Buffer.from(img.bruto).equals(JPEG), 'devolve os mesmos bytes');

    // Tipo vem dos bytes, não do que o navegador declarou.
    const png = await enviarFoto('data:image/jpeg;base64,' + PNG.toString('base64'));
    assert.equal(png.status, 200);
    const servido = await chamar('product-image', { query: { id: String(png.body.id) } });
    assert.equal(servido.headers['content-type'], 'image/png');
});

test('envio de foto: recusa SVG, HTML, lixo e arquivo grande', async function () {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>');
    const html = Buffer.from('<html><script>alert(1)</script></html>');
    const casos = [
        ['data:image/svg+xml;base64,' + svg.toString('base64'), 'SVG'],
        ['data:image/jpeg;base64,' + html.toString('base64'), 'HTML disfarçado de JPEG'],
        ['isso não é base64 !!!', 'texto qualquer'],
        ['', 'vazio'],
        [12345, 'número'],
        ['data:image/jpeg;base64,' + Buffer.concat([JPEG, Buffer.alloc(1600000)]).toString('base64'), 'maior que 1,5 MB']
    ];
    for (const [data, nome] of casos) {
        const r = await enviarFoto(data);
        assert.equal(r.status, 400, nome);
    }
    const inexistente = await chamar('product-image', { query: { id: '999999' } });
    assert.equal(inexistente.status, 404);
    const idRuim = await chamar('product-image', { query: { id: "1' OR 1=1" } });
    assert.equal(idRuim.status, 400);
});

test('produto com foto enviada; foto inexistente ou caminho forjado é recusado', async function () {
    const foto = await enviarFoto(JPEG.toString('base64'));
    const base = { action: 'create', name: 'Burger com foto', category: 'hamburguer', price_cents: 2300 };
    const ok = await chamar('admin-products', { admin: true, body: Object.assign({}, base, { image: foto.body.image }) });
    assert.equal(ok.status, 200);
    const menu = await chamar('menu');
    assert.equal(menu.body.itens.find(function (i) { return i.id === ok.body.produto.id; }).image, foto.body.image);

    for (const ruim of ['api/product-image?id=999999', 'api/product-image?id=1&x=<script>', '/api/product-image?id=1', 'api/admin-orders']) {
        const r = await chamar('admin-products', { admin: true, body: Object.assign({}, base, { image: ruim }) });
        assert.equal(r.status, 400, ruim);
    }
});

// ══════════════════ Ordem do cardápio ══════════════════

function nomesDaCategoria(itens, cat) {
    return itens.filter(function (i) { return i.category === cat; }).map(function (i) { return i.name; });
}

test('cardápio sai agrupado por categoria; produto novo vai para o fim da SUA categoria', async function () {
    await q('UPDATE products SET active = false WHERE id > 13');
    const novo = await chamar('admin-products', { admin: true, body: { action: 'create', name: 'Hambúrguer Secreto', category: 'hamburguer', price_cents: 2500 } });
    const menu = await chamar('menu');
    const cats = menu.body.itens.map(function (i) { return i.category; });
    const ordemCats = cats.filter(function (c, i) { return cats.indexOf(c) === i; });
    assert.deepEqual(ordemCats, ['hamburguer', 'acompanhamento', 'cookie'], 'nada de categoria intercalada');
    const burgers = nomesDaCategoria(menu.body.itens, 'hamburguer');
    assert.equal(burgers[burgers.length - 1], 'Hambúrguer Secreto');
    assert.ok(novo.body.produto.id > 13);
});

test('setas sobem e descem só dentro da categoria e param nas pontas', async function () {
    await q('UPDATE products SET active = false WHERE id > 13');
    const mover = function (id, direction) {
        return chamar('admin-products', { admin: true, body: { action: 'move', id: id, direction: direction } });
    };
    const burgers = async function () { return nomesDaCategoria((await chamar('menu')).body.itens, 'hamburguer'); };

    assert.deepEqual(await burgers(), ['Cheeseburger', 'Cheeseburger Bacon']);
    let r = await mover(2, 'up');
    assert.equal(r.status, 200);
    assert.deepEqual(await burgers(), ['Cheeseburger Bacon', 'Cheeseburger']);
    r = await mover(2, 'up'); // já é o primeiro
    assert.equal(r.status, 200);
    assert.deepEqual(await burgers(), ['Cheeseburger Bacon', 'Cheeseburger']);
    await mover(2, 'down');
    assert.deepEqual(await burgers(), ['Cheeseburger', 'Cheeseburger Bacon']);

    // O primeiro cookie não "sobe" para dentro dos acompanhamentos.
    const antes = nomesDaCategoria((await chamar('menu')).body.itens, 'acompanhamento');
    await mover(9, 'up');
    assert.deepEqual(nomesDaCategoria((await chamar('menu')).body.itens, 'acompanhamento'), antes);

    assert.equal((await mover(1, 'sideways')).status, 400);
    assert.equal((await mover(999999, 'up')).status, 404);
});

test('mudar a categoria leva o produto para o fim da nova categoria', async function () {
    await q('UPDATE products SET active = false WHERE id > 13');
    const r = await chamar('admin-products', {
        admin: true,
        body: { action: 'update', id: 4, name: 'Batata', category: 'hamburguer', price_cents: 800, description: 'teste' }
    });
    assert.equal(r.status, 200);
    const burgers = nomesDaCategoria((await chamar('menu')).body.itens, 'hamburguer');
    assert.equal(burgers[burgers.length - 1], 'Batata');
    await chamar('admin-products', {
        admin: true,
        body: { action: 'update', id: 4, name: 'Batata', category: 'acompanhamento', price_cents: 800, description: 'Porção de batata frita crocante' }
    });
});
