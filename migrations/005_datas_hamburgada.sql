-- ═══════════════════════════════════════════════════════════
--  Migração 005 — Datas das Hamburgadas
--
--  A data de cada edição passa a ser marcada no painel por um
--  responsável (em vez de calculada como "último sábado"), para
--  suportar adiamento. Cada linha é uma edição que aconteceu ou
--  vai acontecer.
--
--  Os pedidos de uma edição vão do dia seguinte à edição anterior
--  até o fim do dia desta (horário de Brasília). A primeira edição
--  cadastrada começa a contar no dia do cadastro.
--
--  Idempotente: pode rodar mais de uma vez. Não mexe em pedidos.
-- ═══════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS events (
    id          SERIAL PRIMARY KEY,
    event_date  DATE NOT NULL UNIQUE CHECK (event_date BETWEEN DATE '2024-01-01' AND DATE '2100-12-31'),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
