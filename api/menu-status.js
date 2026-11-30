'use strict';

// ─────────────────────────────────────────────────────────────
//  GET /api/menu-status
//  Público. Diz quais itens estão esgotados agora.
//
//  O site novo usa /api/menu (cardápio completo). Este endpoint
//  fica para quem ainda está com a versão antiga da página aberta
//  ou em cache. Se falhar, a página segue mostrando tudo — quem
//  barra o pedido de um item esgotado é o create-order.
// ─────────────────────────────────────────────────────────────
const { listarProdutos, aVenda } = require('./_catalog');

module.exports = async (req, res) => {
    if (req.method !== 'GET') {
        res.setHeader('Allow', 'GET');
        return res.status(405).json({ error: 'Método não permitido.' });
    }

    res.setHeader('Cache-Control', 'no-store, max-age=0');

    try {
        const produtos = await listarProdutos({ incluirForaDoCardapio: true });
        const esgotados = produtos
            .filter(function (p) { return !aVenda(p); })
            .map(function (p) { return p.id; });
        return res.status(200).json({ esgotados: esgotados });
    } catch (err) {
        console.error('Erro em menu-status:', err);
        return res.status(200).json({ esgotados: [], erro: true });
    }
};
