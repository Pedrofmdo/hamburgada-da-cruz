-- ═══════════════════════════════════════════════════════════
--  Migração 007 — Início da contagem da primeira Hamburgada
--
--  A primeira Hamburgada cadastrada não tem uma anterior para dizer
--  de quando começam os pedidos dela. Antes, contava só a partir do
--  dia em que a data foi marcada — e os pedidos feitos antes ficavam
--  sem Hamburgada nenhuma.
--
--  count_from guarda esse início. Só é usado na PRIMEIRA edição; nas
--  outras, o início é sempre o dia seguinte à anterior. Vazio = dia
--  seguinte ao último sábado do mês anterior ao evento.
--
--  Idempotente: pode rodar mais de uma vez. Não mexe em pedidos.
-- ═══════════════════════════════════════════════════════════

ALTER TABLE events ADD COLUMN IF NOT EXISTS count_from DATE;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'events_count_from_check') THEN
        ALTER TABLE events ADD CONSTRAINT events_count_from_check
            CHECK (count_from IS NULL OR count_from <= event_date);
    END IF;
END $$;
