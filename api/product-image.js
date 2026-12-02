'use strict';

// ─────────────────────────────────────────────────────────────
//  GET /api/product-image?id=N
//  Público. Devolve a foto de produto enviada pelo painel.
//
//  Cada envio ganha um id novo e nunca é alterado, então pode ficar
//  em cache "para sempre" no navegador e na CDN da Vercel — o banco
//  só é consultado na primeira vez.
//
//  O tipo do arquivo vem do que foi conferido no envio (assinatura
//  dos bytes), nunca do que o navegador disse. `nosniff` + CSP
//  impedem que o navegador trate o arquivo como página.
// ─────────────────────────────────────────────────────────────
const { sql } = require('@vercel/postgres');

module.exports = async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        return res.status(405).json({ error: 'Método não permitido.' });
    }

    const id = Number((req.query || {}).id);
    if (!Number.isInteger(id) || id < 1) {
        return res.status(400).json({ error: 'Imagem inválida.' });
    }

    try {
        const r = await sql`SELECT content_type, data_base64 FROM product_images WHERE id = ${id}`;
        if (r.rows.length === 0) {
            res.setHeader('Cache-Control', 'no-store');
            return res.status(404).json({ error: 'Imagem não encontrada.' });
        }

        const corpo = Buffer.from(r.rows[0].data_base64, 'base64');
        res.statusCode = 200;
        res.setHeader('Content-Type', r.rows[0].content_type);
        res.setHeader('Content-Length', String(corpo.length));
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Security-Policy', "default-src 'none'");
        res.end(req.method === 'HEAD' ? undefined : corpo);
    } catch (err) {
        if (err && err.code === '42P01') {
            return res.status(404).json({ error: 'Imagem não encontrada.' });
        }
        console.error('Erro em product-image:', err);
        return res.status(500).json({ error: 'Erro ao carregar a imagem.' });
    }
};
