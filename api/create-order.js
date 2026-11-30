'use strict';

// ─────────────────────────────────────────────────────────────
//  POST /api/create-order
//  Recebe { items: [{id, quantity}], customer: {...}, notes }.
//  - Recalcula o total no servidor (ignora qualquer preço do cliente).
//  - Confere se cada item está à venda e se o estoque cobre o pedido.
//  - Cria o pedido no Postgres com status "pending".
//  - Gera o link do Checkout Integrado da InfinitePay (Pix ou cartão).
//  - Devolve { order_id, checkout_url, total_formatted } para o front
//    redirecionar o cliente.
//
//  A confirmação do pagamento NÃO acontece aqui: chega depois em
//  api/infinitepay-webhook.js, que marca o pedido como pago e dá
//  baixa no estoque.
// ─────────────────────────────────────────────────────────────
const { sql } = require('@vercel/postgres');
const { mapaDeProdutos, aVenda } = require('./_catalog');
const { createPaymentLink } = require('./_infinitepay');

const MAX_QTY_PER_ITEM = 50;
const MAX_LINHAS = 100;
const MAX_NOTES = 300;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Observação livre do cliente ("sem molho", "buscar às 19h"...).
// Tira caracteres de controle e de direção de texto (mantém a
// quebra de linha), junta espaços repetidos. Vazio vira null.
function limparObservacao(raw) {
    if (typeof raw !== 'string') return null;
    const limpa = raw
        .replace(/\r\n?/g, '\n')
        .replace(/[\u0000-\u0009\u000B-\u001F\u007F​-‏‪-‮⁦-⁩]/g, '')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    return limpa || null;
}

// A InfinitePay precisa de URLs absolutas para redirect e webhook.
// PUBLIC_BASE_URL manda; sem ela, deduz do próprio request (a Vercel
// preenche x-forwarded-host nos previews e em produção).
function baseUrlFrom(req) {
    const configured = String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
    if (configured) return configured;

    const host = req.headers['x-forwarded-host'] || req.headers.host;
    if (!host) return null;
    const proto = req.headers['x-forwarded-proto'] || 'https';
    return proto + '://' + host;
}

module.exports = async (req, res) => {
    if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return res.status(405).json({ error: 'Método não permitido.' });
    }

    if (!process.env.INFINITEPAY_HANDLE) {
        console.error('INFINITEPAY_HANDLE não configurada.');
        return res.status(500).json({ error: 'Pagamento indisponível no momento.' });
    }

    try {
        const body = req.body || {};
        const rawItems = Array.isArray(body.items) ? body.items : [];
        const customer = body.customer || {};

        // ── Validação dos dados do cliente ──
        const name = String(customer.name || '').trim();
        const phone = String(customer.phone || '').trim();
        const email = String(customer.email || '').trim();
        const notes = limparObservacao(body.notes);
        // Só existe consumo no local: 'dinein' (comer no local) ou 'pickup' (retirar).
        // Não há entrega, então nenhum endereço é coletado.
        const fulfillment = customer.fulfillment === 'pickup' ? 'pickup' : 'dinein';

        if (name.length < 2 || name.length > 80) {
            return res.status(400).json({ error: 'Informe seu nome.' });
        }
        const phoneDigits = phone.replace(/\D/g, '');
        if (phoneDigits.length < 10 || phoneDigits.length > 13 || phone.length > 30) {
            return res.status(400).json({ error: 'Informe um telefone válido com DDD.' });
        }
        if (email && (email.length > 120 || !EMAIL_RE.test(email))) {
            return res.status(400).json({ error: 'E-mail inválido.' });
        }
        if (notes && notes.length > MAX_NOTES) {
            return res.status(400).json({ error: 'A observação pode ter no máximo ' + MAX_NOTES + ' caracteres.' });
        }
        if (rawItems.length > MAX_LINHAS) {
            return res.status(400).json({ error: 'Carrinho grande demais.' });
        }

        // ── Junta linhas repetidas do mesmo item ──
        // O estoque é conferido pela soma, não linha a linha.
        const quantidades = new Map();
        for (const raw of rawItems) {
            const id = Number(raw && raw.id);
            const quantity = Number(raw && raw.quantity);
            if (!Number.isInteger(id) || id < 1) {
                return res.status(400).json({ error: 'Item inválido no carrinho.' });
            }
            if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QTY_PER_ITEM) {
                return res.status(400).json({ error: 'Quantidade inválida.' });
            }
            quantidades.set(id, (quantidades.get(id) || 0) + quantity);
        }

        if (quantidades.size === 0) {
            return res.status(400).json({ error: 'Seu carrinho está vazio.' });
        }

        // ── Preço, disponibilidade e estoque: sempre do banco, agora ──
        // A página do cliente pode estar aberta desde antes de o item
        // acabar ou mudar de preço.
        const produtos = await mapaDeProdutos();
        const storedItems = [];
        const acabaram = [];
        const faltam = [];
        let totalCents = 0;

        for (const [id, quantity] of quantidades) {
            const p = produtos.get(id);
            if (!p || !p.active) {
                return res.status(400).json({ error: 'Item inválido no carrinho.' });
            }
            if (quantity > MAX_QTY_PER_ITEM) {
                return res.status(400).json({ error: 'Quantidade inválida.' });
            }
            if (!aVenda(p)) {
                acabaram.push(p.name);
                continue;
            }
            if (p.stock != null && quantity > p.stock) {
                faltam.push(p.name + ' (resta' + (p.stock === 1 ? '' : 'm') + ' ' + p.stock + ')');
                continue;
            }

            totalCents += p.price_cents * quantity;
            storedItems.push({ id: id, name: p.name, quantity: quantity, unit_price_cents: p.price_cents });
        }

        if (acabaram.length > 0) {
            return res.status(409).json({
                error: (acabaram.length === 1 ? 'Acabou: ' : 'Acabaram: ') + acabaram.join(', ') +
                    '. Remova da sacola para continuar.'
            });
        }
        if (faltam.length > 0) {
            return res.status(409).json({
                error: 'Não temos essa quantidade: ' + faltam.join(', ') + '. Diminua na sacola para continuar.'
            });
        }

        // ── Cria o pedido pendente no banco ──
        const itemsJson = JSON.stringify(storedItems);

        const inserted = await sql`
            INSERT INTO orders (items, customer_name, customer_phone, customer_email, fulfillment, total_cents, status, notes)
            VALUES (${itemsJson}::jsonb, ${name}, ${phone}, ${email || null}, ${fulfillment}, ${totalCents}, 'pending', ${notes})
            RETURNING id
        `;
        const orderId = inserted.rows[0].id;

        // ── Gera o link do checkout (Pix ou cartão) ──
        // order_nsu = id do pedido, é como o webhook nos encontra depois.
        const base = baseUrlFrom(req);
        let checkoutUrl;

        try {
            checkoutUrl = await createPaymentLink({
                orderId: orderId,
                items: storedItems,
                customer: { name: name, email: email, phone: phone },
                redirectUrl: base ? base + '/obrigado.html?pedido=' + encodeURIComponent(orderId) : undefined,
                webhookUrl: base ? base + '/api/infinitepay-webhook' : undefined
            });
        } catch (err) {
            // O pedido já está no banco; marca como rejeitado para não
            // ficar "aguardando pagamento" para sempre no painel.
            console.error('Falha ao criar link na InfinitePay:', err);
            await sql`UPDATE orders SET status = 'rejected', updated_at = now() WHERE id = ${orderId}::uuid`;
            return res.status(502).json({ error: 'Não foi possível iniciar o pagamento. Tente novamente.' });
        }

        await sql`UPDATE orders SET checkout_url = ${checkoutUrl}, updated_at = now() WHERE id = ${orderId}::uuid`;

        const totalFormatted = 'R$ ' + (totalCents / 100).toFixed(2).replace('.', ',');

        return res.status(200).json({
            order_id: String(orderId),
            checkout_url: checkoutUrl,
            total_formatted: totalFormatted
        });
    } catch (err) {
        console.error('Erro em create-order:', err);
        return res.status(500).json({ error: 'Erro ao criar o pedido. Tente novamente.' });
    }
};
