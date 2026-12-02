'use strict';

// ─────────────────────────────────────────────────────────────
//  POST /api/admin-upload-image
//  Body: { data: "data:image/jpeg;base64,..." }  (ou só o base64)
//  Resposta: { id, image: "api/product-image?id=N" }
//
//  Protegido pela senha do painel. O painel já reduz a foto antes de
//  mandar; aqui só conferimos e guardamos.
//
//  Segurança:
//   - o tipo é descoberto pelos primeiros bytes do arquivo (JPEG,
//     PNG ou WebP), não pelo que o navegador declarou;
//   - SVG, HTML e qualquer outra coisa são recusados;
//   - limite de 1,5 MB depois de decodificado.
// ─────────────────────────────────────────────────────────────
const { sql } = require('@vercel/postgres');
const { checkAdminAuth } = require('./_auth');

const MAX_BYTES = 1500000;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function tipoPelosBytes(b) {
    if (b.length > 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'image/jpeg';
    if (b.length > 8 && b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))) return 'image/png';
    if (b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
    return null;
}

module.exports = async (req, res) => {
    if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return res.status(405).json({ error: 'Método não permitido.' });
    }

    const denied = checkAdminAuth(req);
    if (denied) {
        return res.status(denied.status).json({ error: denied.error });
    }

    res.setHeader('Cache-Control', 'no-store, max-age=0');

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    let texto = typeof body.data === 'string' ? body.data : '';
    const virgula = texto.indexOf(',');
    if (texto.startsWith('data:') && virgula !== -1) texto = texto.slice(virgula + 1);
    texto = texto.replace(/\s+/g, '');

    if (!texto || texto.length > Math.ceil(MAX_BYTES / 3) * 4 + 4 || !BASE64_RE.test(texto)) {
        return res.status(400).json({ error: 'Arquivo inválido ou grande demais (máx. 1,5 MB).' });
    }

    const bytes = Buffer.from(texto, 'base64');
    if (bytes.length === 0 || bytes.length > MAX_BYTES) {
        return res.status(400).json({ error: 'Arquivo inválido ou grande demais (máx. 1,5 MB).' });
    }

    const tipo = tipoPelosBytes(bytes);
    if (!tipo) {
        return res.status(400).json({ error: 'Envie uma foto em JPG, PNG ou WebP.' });
    }

    try {
        const r = await sql`
            INSERT INTO product_images (content_type, data_base64, size_bytes)
            VALUES (${tipo}, ${bytes.toString('base64')}, ${bytes.length})
            RETURNING id
        `;
        const id = Number(r.rows[0].id);
        console.log('Foto enviada:', id, tipo, bytes.length, 'bytes');
        return res.status(200).json({ ok: true, id: id, image: 'api/product-image?id=' + id });
    } catch (err) {
        if (err && err.code === '42P01') {
            return res.status(503).json({ error: 'Rode a migração 006 no banco antes de enviar fotos.' });
        }
        console.error('Erro em admin-upload-image:', err);
        return res.status(500).json({ error: 'Erro ao salvar a foto.' });
    }
};
