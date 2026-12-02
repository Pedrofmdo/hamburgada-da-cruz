'use strict';

// ─────────────────────────────────────────────────────────────
//  GET /api/admin-orders
//  Lista os pedidos para o painel (admin.html).
//  Protegido por senha (header x-admin-password).
//
//  Query params (todos opcionais):
//    periodo = ed:<id> | ed:proxima | today | 7d | all   (padrão: edição atual)
//              As edições são as datas marcadas no painel (api/_eventos.js).
//    status  = queue | delivered | pending | canceled | all  (padrão: queue)
//    pagamento = pix | credit_card | all
//    local   = dinein | pickup | all
//    q       = busca por nome, telefone ou nº do pedido
//    ordem   = antigos | recentes  (padrão: antigos na cozinha,
//              recentes no resto — a cozinha trabalha por ordem de chegada)
//
//  'queue' é a fila da cozinha: pago e ainda não entregue.
//  O resumo (contadores) olha só o PERÍODO, não os outros filtros.
// ─────────────────────────────────────────────────────────────
const { sql } = require('@vercel/postgres');
const { checkAdminAuth } = require('./_auth');
const { resolverPeriodo, carregarEdicoes } = require('./_eventos');

const MAX_ROWS = 300;
const STATUS = ['queue', 'delivered', 'pending', 'canceled', 'all'];

function umDe(valor, permitidos, padrao) {
    return permitidos.indexOf(valor) !== -1 ? valor : padrao;
}

// Escapa os curingas do LIKE: a busca é texto literal.
function semCuringa(s) {
    return s.replace(/[\\%_]/g, function (c) { return '\\' + c; });
}

module.exports = async (req, res) => {
    if (req.method !== 'GET') {
        res.setHeader('Allow', 'GET');
        return res.status(405).json({ error: 'Método não permitido.' });
    }

    const denied = checkAdminAuth(req);
    if (denied) {
        return res.status(denied.status).json({ error: denied.error });
    }

    // O painel nunca deve ser cacheado por CDN/navegador.
    res.setHeader('Cache-Control', 'no-store, max-age=0');

    try {
        const query = req.query || {};
        const edicoes = await carregarEdicoes();
        const per = resolverPeriodo(query.periodo, edicoes);
        const status = umDe(query.status, STATUS, 'queue');
        const pagamento = umDe(query.pagamento, ['pix', 'credit_card'], null);
        const local = umDe(query.local, ['dinein', 'pickup'], null);
        const ordem = umDe(query.ordem, ['antigos', 'recentes'], status === 'queue' ? 'antigos' : 'recentes');
        const antigosPrimeiro = ordem === 'antigos';

        // ── Busca ──
        const q = String(query.q || '').trim().slice(0, 60);
        const nomeLike = q ? '%' + semCuringa(q) + '%' : null;
        const digitos = q.replace(/\D/g, '');
        const foneLike = digitos.length >= 3 ? '%' + digitos + '%' : null;
        const idLike = /^#?[0-9a-f]{4,8}$/i.test(q) ? q.replace('#', '').toLowerCase() + '%' : null;

        // Uma query só, com os filtros neutralizados por flag —
        // nada de montar SQL por concatenação (risco de injection).
        const result = await sql`
            SELECT id, items, customer_name, customer_phone, customer_email,
                   fulfillment, total_cents, status, created_at, updated_at,
                   payment_method, paid_amount_cents, installments, receipt_url,
                   prep_status, prep_updated_at, notes
            FROM orders
            WHERE (${per.inicio}::timestamptz IS NULL OR created_at >= ${per.inicio}::timestamptz)
              AND (${per.fim}::timestamptz IS NULL OR created_at < ${per.fim}::timestamptz)
              AND CASE ${status}::text
                    WHEN 'queue'     THEN status = 'approved' AND prep_status <> 'delivered'
                    WHEN 'delivered' THEN status = 'approved' AND prep_status = 'delivered'
                    WHEN 'pending'   THEN status = 'pending'
                    WHEN 'canceled'  THEN status = 'rejected'
                    ELSE true
                  END
              AND (${pagamento}::text IS NULL OR payment_method = ${pagamento}::text)
              AND (${local}::text IS NULL OR fulfillment = ${local}::text)
              AND (${nomeLike}::text IS NULL
                   OR customer_name ILIKE ${nomeLike}::text
                   OR (${foneLike}::text IS NOT NULL
                       AND regexp_replace(customer_phone, '[^0-9]', '', 'g') LIKE ${foneLike}::text)
                   OR (${idLike}::text IS NOT NULL AND id::text LIKE ${idLike}::text))
            ORDER BY CASE WHEN ${antigosPrimeiro}::boolean THEN created_at END ASC,
                     created_at DESC
            LIMIT ${MAX_ROWS}
        `;

        const orders = result.rows.map(function (r) {
            return {
                id: String(r.id),
                short_id: String(r.id).slice(0, 8),
                items: r.items,
                customer_name: r.customer_name,
                customer_phone: r.customer_phone,
                customer_email: r.customer_email,
                fulfillment: r.fulfillment,
                total_cents: r.total_cents,
                status: r.status,
                created_at: r.created_at,
                updated_at: r.updated_at,
                payment_method: r.payment_method,
                paid_amount_cents: r.paid_amount_cents,
                installments: r.installments,
                receipt_url: r.receipt_url,
                prep_status: r.prep_status || 'waiting',
                prep_updated_at: r.prep_updated_at,
                notes: r.notes || null
            };
        });

        // ── Resumo do PERÍODO, não da aba aberta ──
        //  Ignora status, busca e demais filtros: senão, abrir a aba
        //  "Entregues" faria o painel dizer que só existem entregues.
        const counts = await sql`
            SELECT
                count(*)::int AS total,
                count(*) FILTER (WHERE status = 'approved')::int AS paid,
                count(*) FILTER (WHERE status = 'pending')::int AS pending,
                count(*) FILTER (WHERE status = 'rejected')::int AS canceled,
                count(*) FILTER (WHERE status = 'approved' AND prep_status <> 'delivered')::int AS queue,
                count(*) FILTER (WHERE status = 'approved' AND prep_status = 'preparing')::int AS preparing,
                count(*) FILTER (WHERE status = 'approved' AND prep_status = 'delivered')::int AS delivered,
                count(*) FILTER (WHERE status = 'approved' AND payment_method = 'pix')::int AS pix,
                count(*) FILTER (WHERE status = 'approved' AND payment_method = 'credit_card')::int AS card,
                COALESCE(sum(total_cents) FILTER (WHERE status = 'approved'), 0)::int AS revenue_cents
            FROM orders
            WHERE (${per.inicio}::timestamptz IS NULL OR created_at >= ${per.inicio}::timestamptz)
              AND (${per.fim}::timestamptz IS NULL OR created_at < ${per.fim}::timestamptz)
        `;
        const c = counts.rows[0];

        const summary = {
            total_orders: c.total,
            paid_orders: c.paid,
            pending_orders: c.pending,
            canceled_orders: c.canceled,
            revenue_cents: c.revenue_cents,
            queue_orders: c.queue,
            preparing_orders: c.preparing,
            delivered_orders: c.delivered,
            pix_orders: c.pix,
            card_orders: c.card,
            // Avisa o painel quando a listagem foi cortada pelo limite.
            truncated: orders.length >= MAX_ROWS
        };

        return res.status(200).json({
            orders: orders,
            summary: summary,
            periodo: per.periodo,
            status: status,
            ordem: ordem,
            edicoes: edicoes.edicoes,
            edicao_atual: edicoes.atual,
            sugestao: edicoes.sugestao,
            intervalo_minimo_dias: edicoes.intervalo_minimo_dias
        });
    } catch (err) {
        console.error('Erro em admin-orders:', err);
        return res.status(500).json({ error: 'Erro ao carregar os pedidos.' });
    }
};
