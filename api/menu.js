'use strict';

// ─────────────────────────────────────────────────────────────
//  GET /api/menu
//  Público. O cardápio que o site mostra, vindo do banco.
//
//  Devolve só o que o cliente precisa ver. Não expõe a quantidade
//  em estoque nem o que está fora do cardápio: isso é do painel.
//  Item esgotado continua na lista, com sold_out: true, para o
//  site mostrar o selo "Esgotado" em vez de sumir com ele.
// ─────────────────────────────────────────────────────────────
const { listarProdutos, aVenda } = require('./_catalog');

module.exports = async (req, res) => {
    if (req.method !== 'GET') {
        res.setHeader('Allow', 'GET');
        return res.status(405).json({ error: 'Método não permitido.' });
    }

    // Durante o evento o estoque muda a todo minuto: nada de cache.
    res.setHeader('Cache-Control', 'no-store, max-age=0');

    try {
        const produtos = await listarProdutos();
        return res.status(200).json({
            itens: produtos.map(function (p) {
                return {
                    id: p.id,
                    name: p.name,
                    description: p.description,
                    category: p.category,
                    price_cents: p.price_cents,
                    image: p.image,
                    sold_out: !aVenda(p)
                };
            })
        });
    } catch (err) {
        console.error('Erro em menu:', err);
        // O site cai no cardápio embutido; o create-order continua
        // sendo quem decide o que pode ser vendido.
        return res.status(503).json({ error: 'Cardápio indisponível.' });
    }
};
