-- ═══════════════════════════════════════════════════════════
--  Migração 006 — Fotos enviadas pelo painel
--
--  A Vercel não guarda arquivos enviados (o disco das funções é
--  apagado a cada execução), então a foto fica no próprio banco.
--  O painel reduz a imagem antes de enviar (~150 KB), e o site a
--  busca em /api/product-image?id=N, com cache longo no navegador
--  e na CDN — cada envio gera um id novo, então nunca muda.
--
--  A imagem é guardada em base64 (texto) e não em bytea: assim ela
--  passa igual pelo driver da Vercel e pelo driver local.
--
--  products.image passa a aceitar também 'api/product-image?id=N'.
--
--  Idempotente: pode rodar mais de uma vez. Não mexe em pedidos.
-- ═══════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS product_images (
    id           SERIAL PRIMARY KEY,
    -- Só tipos de imagem "inofensivos": nada de SVG (pode ter script).
    content_type TEXT    NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
    data_base64  TEXT    NOT NULL,
    size_bytes   INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 2000000),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
