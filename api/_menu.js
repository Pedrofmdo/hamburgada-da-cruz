'use strict';

// ─────────────────────────────────────────────────────────────
//  CARDÁPIO PADRÃO
//
//  Desde a migração 004 o cardápio de verdade mora no banco
//  (tabela `products`), editável pela aba Estoque do painel.
//
//  Esta lista ficou para duas coisas:
//   1. Plano B: se a tabela ainda não existir (migração não
//      rodada), o servidor vende com ela em vez de derrubar o site.
//   2. Referência da semente: a migração 004 insere estes mesmos
//      itens, com os mesmos ids.
//
//  Preços em CENTAVOS para evitar erro de ponto flutuante.
// ─────────────────────────────────────────────────────────────
const PRODUTOS_PADRAO = [
    { id: 1,  name: 'Cheeseburger',       category: 'hamburguer',     priceCents: 1800, image: 'IMGS/Hamburguer sendo mostrado.jpg',
        description: 'Pão, hambúrguer 100g, 2 queijos e molho da casa' },
    { id: 2,  name: 'Cheeseburger Bacon', category: 'hamburguer',     priceCents: 2000, image: 'IMGS/Hamburguer sendo mostrado.jpg',
        description: 'Pão, hambúrguer 100g, 2 queijos, bacon crocante e molho da casa' },
    { id: 3,  name: 'Batata e Refrigerante', category: 'acompanhamento', priceCents: 1500, image: 'IMGS/BatataRefrigerante.jpg',
        description: 'Porção de batata frita crocante + refrigerante lata 350ml' },
    { id: 4,  name: 'Batata',             category: 'acompanhamento', priceCents: 800,  image: 'IMGS/Batata.jpg',
        description: 'Porção de batata frita crocante' },
    { id: 5,  name: 'Coca-Cola',          category: 'acompanhamento', priceCents: 800,  image: 'IMGS/Refrigerante.jpg', description: 'Lata 350ml' },
    { id: 6,  name: 'Coca-Cola Zero',     category: 'acompanhamento', priceCents: 800,  image: 'IMGS/Refrigerante.jpg', description: 'Lata 350ml' },
    { id: 7,  name: 'Guaraná',            category: 'acompanhamento', priceCents: 800,  image: 'IMGS/Guarana.jpg',      description: 'Lata 350ml' },
    { id: 8,  name: 'Guaraná Zero',       category: 'acompanhamento', priceCents: 800,  image: 'IMGS/Guarana.jpg',      description: 'Lata 350ml' },
    { id: 9,  name: 'Cookie Chocochip',   category: 'cookie',         priceCents: 1400, image: 'IMGS/Chocochip.jpeg',
        description: 'Massa tradicional, com gotas de chocolate e finalizado com flor de sal' },
    { id: 10, name: 'Cookie Duplochoco',  category: 'cookie',         priceCents: 1800, image: 'IMGS/Duplochoco.jpeg',
        description: 'Massa de cacau 100%, com gotas de chocolate branco' },
    { id: 11, name: 'Cookie Nutella',     category: 'cookie',         priceCents: 1800, image: 'IMGS/Nutela.jpeg',
        description: 'Massa tradicional, gotas de chocolate preto, recheio de nutella e finalizado com flor de sal' },
    { id: 12, name: 'Cookie Limão Siciliano com Frutas Vermelhas', category: 'cookie', priceCents: 1800, image: 'IMGS/Cookie-Limão-Frutas-vermelhas.jpeg',
        description: 'Massa tradicional, gotas de chocolate branco, recheado de brigadeiro de limão siciliano e geleia de frutas vermelhas' },
    { id: 13, name: 'Cookie Red Velvet',  category: 'cookie',         priceCents: 1800, image: 'IMGS/Redvelvet.jpeg',
        description: 'Massa red velvet e gotas de chocolate branco, recheado com brigadeiro de cream cheese e geleia de frutas vermelhas' }
];

module.exports = { PRODUTOS_PADRAO };
