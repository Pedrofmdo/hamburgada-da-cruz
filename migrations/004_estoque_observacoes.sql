-- ═══════════════════════════════════════════════════════════
--  Migração 004 — Cardápio no banco, estoque e observações
--
--  1. Tabela `products`: o cardápio sai do código e passa a ser
--     editado pela aba Estoque do painel (criar produto, mudar
--     preço, repor estoque, esgotar). Já nasce com os 13 itens de
--     hoje, com os mesmos ids, e traz o liga/desliga que estava em
--     `menu_availability`.
--  2. `orders.notes`: observação que o cliente escreve no pedido.
--
--  Estoque: NULL = sem controle (vende à vontade). Um número baixa
--  sozinho quando o pagamento é confirmado; em 0 o item aparece
--  como esgotado no site.
--
--  Idempotente: pode rodar mais de uma vez. Rode ANTES do deploy.
-- ═══════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS products (
    id          SERIAL PRIMARY KEY,
    name        TEXT    NOT NULL CHECK (char_length(name) BETWEEN 2 AND 60),
    description TEXT    NOT NULL DEFAULT '' CHECK (char_length(description) <= 200),
    category    TEXT    NOT NULL CHECK (category IN ('hamburguer', 'acompanhamento', 'cookie')),
    -- Mínimo de R$ 1,00: é o menor valor que a InfinitePay cobra.
    price_cents INTEGER NOT NULL CHECK (price_cents BETWEEN 100 AND 100000),
    image       TEXT,
    -- Liga/desliga manual ("Marcar esgotado").
    available   BOOLEAN NOT NULL DEFAULT true,
    -- NULL = sem controle de estoque.
    stock       INTEGER CHECK (stock IS NULL OR stock BETWEEN 0 AND 100000),
    -- false = fora do cardápio (não é apagado: pedidos antigos apontam para ele).
    active      BOOLEAN NOT NULL DEFAULT true,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Semente: o cardápio atual, com o estado de "esgotado" da migração 003.
INSERT INTO products (id, name, description, category, price_cents, image, available, sort_order)
SELECT v.id, v.name, v.description, v.category, v.price_cents, v.image,
       COALESCE(m.available, true), v.id * 10
FROM (VALUES
    (1,  'Cheeseburger',       'Pão, hambúrguer 100g, 2 queijos e molho da casa', 'hamburguer', 1800, 'IMGS/Hamburguer sendo mostrado.jpg'),
    (2,  'Cheeseburger Bacon', 'Pão, hambúrguer 100g, 2 queijos, bacon crocante e molho da casa', 'hamburguer', 2000, 'IMGS/Hamburguer sendo mostrado.jpg'),
    (3,  'Batata e Refrigerante', 'Porção de batata frita crocante + refrigerante lata 350ml', 'acompanhamento', 1500, 'IMGS/BatataRefrigerante.jpg'),
    (4,  'Batata',             'Porção de batata frita crocante', 'acompanhamento', 800, 'IMGS/Batata.jpg'),
    (5,  'Coca-Cola',          'Lata 350ml', 'acompanhamento', 800, 'IMGS/Refrigerante.jpg'),
    (6,  'Coca-Cola Zero',     'Lata 350ml', 'acompanhamento', 800, 'IMGS/Refrigerante.jpg'),
    (7,  'Guaraná',            'Lata 350ml', 'acompanhamento', 800, 'IMGS/Guarana.jpg'),
    (8,  'Guaraná Zero',       'Lata 350ml', 'acompanhamento', 800, 'IMGS/Guarana.jpg'),
    (9,  'Cookie Chocochip',   'Massa tradicional, com gotas de chocolate e finalizado com flor de sal', 'cookie', 1400, 'IMGS/Chocochip.jpeg'),
    (10, 'Cookie Duplochoco',  'Massa de cacau 100%, com gotas de chocolate branco', 'cookie', 1800, 'IMGS/Duplochoco.jpeg'),
    (11, 'Cookie Nutella',     'Massa tradicional, gotas de chocolate preto, recheio de nutella e finalizado com flor de sal', 'cookie', 1800, 'IMGS/Nutela.jpeg'),
    (12, 'Cookie Limão Siciliano com Frutas Vermelhas', 'Massa tradicional, gotas de chocolate branco, recheado de brigadeiro de limão siciliano e geleia de frutas vermelhas', 'cookie', 1800, 'IMGS/Cookie-Limão-Frutas-vermelhas.jpeg'),
    (13, 'Cookie Red Velvet',  'Massa red velvet e gotas de chocolate branco, recheado com brigadeiro de cream cheese e geleia de frutas vermelhas', 'cookie', 1800, 'IMGS/Redvelvet.jpeg')
) AS v (id, name, description, category, price_cents, image)
LEFT JOIN menu_availability m ON m.item_id = v.id
ON CONFLICT (id) DO NOTHING;

-- Os ids acima foram inseridos na mão: o próximo produto criado
-- pelo painel precisa começar depois deles.
SELECT setval(pg_get_serial_sequence('products', 'id'), GREATEST((SELECT max(id) FROM products), 1));

CREATE INDEX IF NOT EXISTS idx_products_ordem ON products (active, sort_order, id);

-- ── Observações do cliente ──
ALTER TABLE orders ADD COLUMN IF NOT EXISTS notes TEXT;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_notes_len_check') THEN
        ALTER TABLE orders ADD CONSTRAINT orders_notes_len_check CHECK (notes IS NULL OR char_length(notes) <= 300);
    END IF;
END $$;

-- A tabela menu_availability fica, sem uso, até ter certeza de que
-- não vai voltar atrás. Pode apagar depois com:
--   DROP TABLE menu_availability;
