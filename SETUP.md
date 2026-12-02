# Hamburgada dos Amigos da Cruz — Guia de Configuração (Pedido + Pix)

Este guia cobre o fluxo **carrinho → checkout → Pix estático**, rodando no **free tier do Vercel** com **Vercel Postgres (Neon)**.

O front continua 100% HTML/CSS/JS vanilla. O backend são funções serverless na pasta [`/api`](api/). O Pix é gerado **sem nenhuma API externa** — é só uma string formatada (padrão do Banco Central) + checksum.

---

## 1. Como funciona

1. Cliente adiciona itens ao carrinho (salvo em `localStorage`).
2. No checkout, o front chama `POST /api/create-order` mandando **só `id` e `quantidade`** — nunca o preço.
3. O servidor **recalcula o total** com a tabela confiável em [`api/_menu.js`](api/_menu.js), grava o pedido no Postgres com status `pending` e **gera o Pix Copia e Cola** com o valor exato ([`api/_pix.js`](api/_pix.js)).
4. O front recebe `{ order_id, pix_payload, total_formatted }` e renderiza o **QR Code** (lib vendorizada em [`vendor/qrcode.js`](vendor/qrcode.js), roda no navegador) + o **Copia e Cola**.
5. O cliente paga no app do banco e **envia o comprovante pelo WhatsApp**. A confirmação é **manual** (Pix estático não tem retorno automático).

> ⚠️ Como não há webhook, o pedido fica sempre `pending` no banco. A confirmação é feita por você, conferindo o comprovante recebido. Se no futuro quiser confirmação automática, é preciso um Pix **dinâmico** via PSP/banco (com API) — fora do escopo atual.

---

## 2. Variáveis de ambiente

| Variável | Para que serve | Onde configurar |
|---|---|---|
| `PIX_KEY` | Chave Pix que recebe o dinheiro (e-mail, telefone, CPF/CNPJ ou aleatória) | Vercel → Settings → Environment Variables |
| `PIX_MERCHANT_NAME` | Nome do recebedor (máx 25, sem acento) | idem |
| `PIX_MERCHANT_CITY` | Cidade do recebedor (máx 15, sem acento) | idem |
| `POSTGRES_URL` / `DATABASE_URL` | Conexão do banco | Criadas **automaticamente** pelo Storage |

O arquivo [`.env.example`](.env.example) documenta as chaves sem valores.

### Onde consigo a chave Pix
No app do seu banco: **Pix → Minhas chaves**. Use uma chave da conta que deve **receber** os pagamentos. Recomendo uma chave **aleatória** dedicada ao negócio (não expõe seu telefone/CPF no QR).

---

## 3. Configurar o banco (Vercel Postgres / Neon)

1. Projeto no Vercel → aba **Storage** → **Create Database** → **Postgres** (Neon) → free tier.
2. **Connect Project** — isso injeta `POSTGRES_URL`, `DATABASE_URL` etc. automaticamente.
3. Rode a migração de [`schema.sql`](schema.sql):
   - **Dashboard:** Storage → seu banco → aba **Query** → cole o `schema.sql` → **Run**.
   - **Neon console:** <https://console.neon.tech> → **SQL Editor** → cole e rode.
   - **Local (CLI):**
     ```bash
     npm i -g vercel
     vercel link
     vercel env pull .env   # baixa POSTGRES_URL etc.
     ```

---

## 4. Configurar as variáveis Pix no Vercel

Settings → **Environment Variables** → adicione (Production **e** Preview):
```
PIX_KEY            = sua-chave-pix
PIX_MERCHANT_NAME  = HAMBURGADA DA CRUZ
PIX_MERCHANT_CITY  = JOAO PESSOA
```
Sem `PIX_KEY`, a API responde 500 com "Pagamento indisponível no momento." (proposital).

---

## 5. Deploy

```bash
git add .
git commit -m "Pagamento via Pix estático (substitui Mercado Pago)"
git push
```
O Vercel instala [`@vercel/postgres`](package.json) e publica os arquivos estáticos + funções `/api`.

---

## 6. Testar o fluxo completo

1. Garanta que `PIX_KEY`, `PIX_MERCHANT_NAME`, `PIX_MERCHANT_CITY` e o banco estão configurados.
2. Faça o deploy (ou use a URL de Preview).
3. No site: adicione itens → carrinho → **Continuar** → preencha nome/telefone e escolha **Consumir no local** ou **Retirar no local** → **Gerar Pix do pedido**.
4. Aparece o **QR Code + Copia e Cola** com o valor. Confira no banco que o pedido foi gravado:
   ```sql
   SELECT id, customer_name, total_cents, status, created_at
   FROM orders ORDER BY created_at DESC LIMIT 5;
   ```
5. **Teste o Pix de verdade com um valor baixo:** abra o app do seu banco, escaneie o QR (ou cole o código) e confirme que:
   - o **recebedor** é a conta certa;
   - o **valor** bate exatamente com o pedido.
6. O cliente clica em **Enviar comprovante no WhatsApp** para você confirmar.

> Dica de validação técnica: o CRC16 e a montagem do payload foram checados contra o valor-cheque padrão do CRC-16/CCITT-FALSE. Qualquer app de banco que ler o QR sem erro confirma que o BR Code está válido.

---

## 7. Painel de pedidos (`/admin.html`)

Painel interno para acompanhar os pedidos. Mostra faturamento pago do periodo,
itens, cliente, telefone (link direto no WhatsApp), consumir/retirar e o status
de pagamento. Atualiza sozinho a cada 20s e da um bipe quando um pedido novo e pago.

**Acesso:** `https://seusite.com/admin.html`

**Configurar a senha:**

```bash
# gere uma senha forte
openssl rand -base64 24

# local: coloque no .env
ADMIN_PASSWORD=a_senha_gerada

# producao: Vercel > Settings > Environment Variables
```

A senha tem **minimo de 8 caracteres**. Se `ADMIN_PASSWORD` estiver vazia ou
curta demais, o painel devolve 500 e nao abre — nunca vira "entra todo mundo".

**Filtros:** Hoje / 7 dias / Tudo, cruzados com Todos / Pagos / Aguardando.

> **Atencao — enquanto o pagamento for Pix estatico, o status nunca vira `PAGO`
> sozinho.** O Pix estatico nao tem confirmacao: o dinheiro cai direto na chave
> e o banco nao avisa o sistema. Todo pedido fica `Aguardando`. A confirmacao
> automatica so passa a funcionar com o checkout da InfinitePay e o webhook.

---

## 8. InfinitePay — Checkout Integrado

O pagamento passou do **Pix estatico** para o **Checkout Integrado da InfinitePay**.
Motivo: o Pix estatico nao tinha confirmacao nenhuma (o banco nao avisa o sistema),
entao nenhum pedido conseguia virar `PAGO` sozinho. Pela InfinitePay o Pix continua
**0%** e passa a confirmar automaticamente, e o cartao entra junto.

### Fluxo

```
Cliente finaliza o pedido
  -> api/create-order.js       recalcula o total no servidor, grava 'pending',
                               pede o link a InfinitePay, devolve checkout_url
  -> cliente e redirecionado   paga com Pix ou cartao no checkout da InfinitePay
  -> api/infinitepay-webhook   confirma no /payment_check e marca 'approved'
  -> obrigado.html             consulta /api/order-status e mostra o resultado
  -> admin.html                mostra PAGO, com metodo e comprovante
```

### Configurar

1. **App InfinitePay** > Vendas > Checkout > Configuracoes > **Habilitar Checkout Integrado**
2. **Ligar o repasse de taxas** no app (Link de Pagamento > repasse). Sem isso a
   hamburgada absorve ate 16,66% num parcelamento em 12x. A API **nao permite
   limitar o numero de parcelas** — o repasse e o que protege a margem.
3. Variaveis de ambiente:

```
INFINITEPAY_HANDLE=ccaminhodacruz       # InfiniteTag SEM o "$"
PUBLIC_BASE_URL=https://seusite.com     # sem barra no final
```

4. Rodar a migracao do banco: [`migrations/001_infinitepay.sql`](migrations/001_infinitepay.sql)

### Autenticacao

**Nao precisa.** Testado contra a API real: o endpoint `/links` identifica a conta
so pelo `handle`. Nao ha OAuth nem Bearer token neste fluxo. (Existe uma API de
e-commerce separada em `api.infinitepay.io/v2` que usa OAuth, mas nao e necessaria
para o Checkout Integrado.)

### Armadilha do payment_check

`POST /payment_check` responde **HTTP 200 mesmo quando NAO houve pagamento** —
devolve `{"success": false}` com status 200. Nunca use `res.ok` como prova de
pagamento. O codigo checa `success === true && paid === true`
(ver [`api/_infinitepay.js`](api/_infinitepay.js)).

### Por que o webhook nao e confiavel sozinho

A InfinitePay **nao assina** o webhook (sem HMAC, sem segredo). Quem descobrisse a
URL poderia postar "pago" e liberar pedido de graca. Por isso
[`api/infinitepay-webhook.js`](api/infinitepay-webhook.js) usa o corpo recebido
apenas para saber **qual** pedido conferir, e a decisao vem do `/payment_check` +
comparacao com o total gravado no nosso banco.

### Sobre valores

Com repasse de taxas o cliente paga **mais** que o total do pedido
(`paid_amount` > `amount`). O webhook aprova quando o pago **cobre** o total, e o
painel mostra a diferenca para nao confundir na hora de bater o caixa.

---

## 9. Rodar local (sem Vercel CLI)

```bash
npm install
node dev-server.js          # http://localhost:3000
```

O [`dev-server.js`](dev-server.js) reproduz o que a Vercel faz: serve os arquivos
estaticos e roteia `/api/*` para os handlers em `api/`. Sem dependencias, sem CLI
e sem conta. Ele le o `.env` sozinho e recarrega os handlers a cada request
(editou, e so dar F5).

Precisa de um `POSTGRES_URL` valido no `.env` — qualquer Postgres serve
(Neon free, Supabase, ou um local).

### O webhook nao chega em localhost

A InfinitePay precisa de uma URL publica para confirmar o pagamento. Em
`localhost` o link e gerado e da pra pagar, mas o pedido nunca vira `PAGO`.

Para testar a confirmacao ponta a ponta, exponha o servidor local:

```bash
# tunel sem cadastro
cloudflared tunnel --url http://localhost:3000

# no .env, aponte para a URL que ele imprimir:
PUBLIC_BASE_URL=https://algo-aleatorio.trycloudflare.com
```

Reinicie o `dev-server.js` depois de mudar o `.env`.

---

## 10. Acompanhamento de preparo (cozinha)

Cada pedido **pago** ganha no painel um controle de tres estados:

```
Na fila  ->  Em preparo  ->  Entregue
```

A equipe clica direto no card. Da para voltar um estado (corrige clique errado).
O painel mostra ha quanto tempo o pedido esta no estado atual, para nao esquecerem
ninguem na fila.

### Dois eixos separados

`status` e o estado do PAGAMENTO (`pending`/`approved`/`rejected`), decidido
**apenas** pelo webhook depois de conferir na InfinitePay.

`prep_status` e o estado da COZINHA (`waiting`/`preparing`/`delivered`), decidido
pela equipe no painel.

Sao colunas diferentes de proposito: **nenhuma acao de tela pode marcar um pedido
como pago**. O endpoint so aceita pedidos que ja estao `approved`.

### Abas do painel

| Aba | Mostra |
|---|---|
| **Cozinha** (padrao) | Pago e ainda nao entregue — a fila de trabalho |
| **Entregues** | Pago e ja entregue — historico do dia |
| **Aguardando** | Pedido criado, pagamento nao confirmado |
| **Todos** | Tudo do periodo |

Cada aba tem um contador. Os contadores sao calculados **sobre o periodo inteiro,
no banco** — nunca sobre a aba aberta, senao abrir "Entregues" faria o painel
dizer que so existem entregues. Tambem nao sofrem com o LIMIT da listagem.

### Migracao

Rode [`migrations/002_preparo.sql`](migrations/002_preparo.sql). Alem das colunas,
ele cria um CHECK constraint: um valor invalido e recusado **pelo banco**, mesmo
que alguem tente por SQL direto.

---

## 11. Itens esgotados e cancelamento de pedidos

### Aba "Itens" do painel

Liga e desliga cada item do cardapio, sem deploy. Serve para quando
acaba algo no meio do evento: desliga no painel e o item sai do site na hora.

O item desligado **continua aparecendo** no cardapio, apagado e com o selo
"Esgotado hoje". E mais honesto do que sumir: o cliente ve que o produto
existe e acabou hoje, em vez de achar que o site esta incompleto. Se a
categoria inteira acabar, o filtro dela some.

**Onde fica o que:**

| | Onde | Por que |
|---|---|---|
| Nome e preco | `api/_menu.js` (codigo) | Preco nao pode ser alterado por ninguem de fora |
| Ligado/desligado | tabela `menu_availability` | Muda durante o evento, sem deploy |

Item que nao esta na tabela conta como **a venda**. Nao e preciso semear nada,
e um item novo ja nasce vendendo.

**Tres camadas, porque a tela nunca e a unica defesa:**

1. O cardapio marca o item como esgotado (`/api/menu-status`)
2. O botao de adicionar fica travado
3. **`create-order` recusa com 409** — pega quem estava com a pagina aberta
   desde antes de o item acabar, e diz qual item foi

Se a tabela ainda nao existir (migracao 003 nao rodada), `idsEsgotados()`
devolve vazio em vez de estourar: um deploy fora de ordem nao derruba a
venda do site.

### Cancelar pedido parado

Pedido que fica `pending` e cliente que desistiu no meio do pagamento. Na aba
**Aguardando** cada pedido ganha um botao **Cancelar**, e ha um botao para
cancelar de uma vez todos os parados.

**Duas travas** em `api/admin-cancel-order.js`:

1. So cancela quem esta `pending` — pedido pago nunca e tocado
2. So depois de **10 minutos** — o webhook chega em segundos, e a espera
   evita cancelar alguem que esta com o app do banco aberto. Antes disso o
   botao aparece travado, contando quanto falta.

Cancelar aqui e uma anotacao nossa: **nao estorna nada** e nao fala com a
InfinitePay. Se o pagamento cair depois, o webhook acha o pedido e marca
como pago normalmente — ou seja, um cancelamento errado se conserta sozinho.

### Migracao

Rode [`migrations/003_disponibilidade.sql`](migrations/003_disponibilidade.sql)
**antes** de subir esta versao. Sem ela, a aba Itens nao carrega (o resto do
site continua normal).

---

## 12. Estoque, cardapio no banco, observacoes e filtros por edicao

- **Cardapio no banco** (tabela `products`): a aba **Estoque** do painel cria
  produto, muda nome/preco/descricao/foto, repoe estoque, marca esgotado e tira
  do cardapio. O site le de `/api/menu`; a lista em `script.js` e so plano B.
- **Estoque**: vazio = sem controle. Com numero, baixa sozinho quando o
  pagamento confirma (no webhook, no mesmo comando SQL que aprova, entao um
  webhook repetido nao baixa duas vezes). Em 0 o item aparece esgotado e o
  `create-order` recusa pedir mais do que tem.
- **Observacoes**: campo opcional no checkout (ate 300 caracteres), destacado
  no card do pedido no painel.
- **Data da Hamburgada** (`api/_eventos.js`, `api/admin-events.js`, tabela
  `events`): um responsavel marca no topo do painel a data da proxima edicao
  (normalmente o ultimo sabado, mas pode adiar mudando a data). Os pedidos de
  uma edicao vao do dia seguinte a edicao anterior ate o fim do dia dela,
  horario de Brasilia. Depois que o dia passa, o painel pede a data da
  proxima; ate la, os pedidos novos ficam em "Proxima Hamburgada (data a
  definir)". Mudar ou desmarcar a data nunca mexe nos pedidos.
  A PRIMEIRA Hamburgada cadastrada conta desde "contar pedidos a partir de"
  (`events.count_from`, migracao 007); vazio = dia seguinte ao ultimo sabado
  do mes anterior. Antes de salvar, o painel mostra uma previa (quantos
  pedidos entram) e avisos; data ja passada, a mais de 60 dias, a menos de 15
  dias da vizinha ou que tira pedidos da edicao so e gravada com confirmacao
  (o servidor exige `confirmar: true`).
- Filtros: busca, Pix/cartao, consumir/retirar e cancelados; a Cozinha mostra
  o mais antigo primeiro.
- **Ordem do cardapio**: o site agrupa sempre por categoria (Hamburgueres →
  Acompanhamentos → Cookies), com titulo por secao. Dentro da categoria, a
  ordem e a das setas ▲▼ da aba Estoque. Produto novo (ou que muda de
  categoria) vai para o fim da categoria dele.
- **Fotos enviadas** (`api/admin-upload-image.js`, `api/product-image.js`,
  tabela `product_images`): o painel reduz a foto no navegador (max. 1000px,
  JPEG) e envia. A Vercel nao guarda arquivo enviado, por isso a foto fica no
  banco (base64) e e servida com cache de 1 ano. So JPEG/PNG/WebP, conferidos
  pelos bytes; SVG e recusado.

### Migracoes

Rode no Neon **antes** do deploy:
[`migrations/004_estoque_observacoes.sql`](migrations/004_estoque_observacoes.sql)
(sem ela o pedido nao grava — coluna `notes`),
[`migrations/005_datas_hamburgada.sql`](migrations/005_datas_hamburgada.sql)
(sem ela o painel funciona, mas nao deixa marcar data) e
[`migrations/006_fotos_produtos.sql`](migrations/006_fotos_produtos.sql)
(sem ela o resto funciona, mas o envio de foto da erro) e
[`migrations/007_inicio_contagem.sql`](migrations/007_inicio_contagem.sql)
(sem ela o painel funciona, mas nao deixa escolher "contar pedidos a partir de").

### Testes

```bash
TEST_DATABASE_URL=postgres://usuario@localhost:5432/banco_de_teste npm test
```

O banco de teste e **apagado e recriado**; o teste so aceita `localhost`.

---

## Segurança (mantida)
- [x] Preço **sempre** recalculado no servidor ([`api/create-order.js`](api/create-order.js)); o cliente manda só `id`+`quantidade`.
- [x] O valor do Pix é o total calculado no servidor — o navegador não influencia o valor cobrado.
- [x] Painel protegido por senha comparada em **tempo constante** (`api/_auth.js`), para nao vazar a senha caractere a caractere pelo tempo de resposta.
- [x] Painel envia `Cache-Control: no-store` — nenhum dado de pedido fica em cache de CDN ou navegador.
- [x] Nenhum segredo no front. A `PIX_KEY` fica só no servidor (e, de qualquer forma, uma chave Pix não é secreta — serve para receber).

---

## Arquivos

| Arquivo | Papel |
|---|---|
| [`api/_menu.js`](api/_menu.js) | Cardapio padrao: plano B se a tabela `products` nao existir |
| [`api/_pix.js`](api/_pix.js) | **LEGADO** — Pix estatico, fora do fluxo desde a migracao para a InfinitePay |
| [`api/create-order.js`](api/create-order.js) | Recalcula total, grava pedido, retorna `checkout_url` |
| [`vendor/qrcode.js`](vendor/qrcode.js) | **LEGADO** — so era usado pela tela do Pix estatico |
| [`schema.sql`](schema.sql) | Tabela `orders` |
| [`package.json`](package.json) | Dependência do backend (`@vercel/postgres`) |
| [`.env.example`](.env.example) | Documentação das variáveis |
| [`api/_infinitepay.js`](api/_infinitepay.js) | Cliente do Checkout Integrado (cria link, confere pagamento) |
| [`api/infinitepay-webhook.js`](api/infinitepay-webhook.js) | Recebe a notificacao, confirma na fonte e aprova o pedido |
| [`api/order-status.js`](api/order-status.js) | Status publico e minimo de um pedido (usado pelo obrigado.html) |
| [`obrigado.html`](obrigado.html) | Pagina de retorno do checkout |
| [`migrations/001_infinitepay.sql`](migrations/001_infinitepay.sql) | Colunas de pagamento; remove sobras do Mercado Pago |
| [`dev-server.js`](dev-server.js) | Servidor local que imita a Vercel (so para desenvolvimento) |
| [`admin.html`](admin.html) | Painel de pedidos (login, filtros, auto-refresh) |
| [`api/admin-orders.js`](api/admin-orders.js) | Lista os pedidos para o painel (protegido por senha) |
| [`api/admin-update-order.js`](api/admin-update-order.js) | Muda o estado de preparo (so em pedido pago) |
| [`migrations/002_preparo.sql`](migrations/002_preparo.sql) | Colunas de preparo + CHECK constraint |
| [`api/_catalog.js`](api/_catalog.js) | Le o cardapio do banco (fonte de verdade do preco e do estoque) |
| [`api/_eventos.js`](api/_eventos.js) | Edicoes a partir das datas marcadas no painel |
| [`api/admin-events.js`](api/admin-events.js) | Marcar, adiar e desmarcar a data da Hamburgada |
| [`migrations/005_datas_hamburgada.sql`](migrations/005_datas_hamburgada.sql) | Tabela `events` (datas das edicoes) |
| [`api/admin-upload-image.js`](api/admin-upload-image.js) | Recebe a foto enviada pelo painel |
| [`api/product-image.js`](api/product-image.js) | Publico: serve a foto enviada (cache longo) |
| [`migrations/006_fotos_produtos.sql`](migrations/006_fotos_produtos.sql) | Tabela `product_images` |
| [`migrations/007_inicio_contagem.sql`](migrations/007_inicio_contagem.sql) | `events.count_from` (inicio da 1a Hamburgada) |
| [`api/menu.js`](api/menu.js) | Publico: cardapio do site, sem expor estoque |
| [`api/menu-status.js`](api/menu-status.js) | Publico: o que esta esgotado (paginas antigas em cache) |
| [`api/admin-products.js`](api/admin-products.js) | Aba Estoque do painel |
| [`migrations/004_estoque_observacoes.sql`](migrations/004_estoque_observacoes.sql) | Tabela `products` + `orders.notes` |
| [`tests/`](tests/) | Testes das APIs (`npm test`) |
| [`api/admin-cancel-order.js`](api/admin-cancel-order.js) | Cancela pedido parado ha mais de 10 min |
| [`migrations/003_disponibilidade.sql`](migrations/003_disponibilidade.sql) | Tabela `menu_availability` |
| [`api/_auth.js`](api/_auth.js) | Checagem da senha do painel, em tempo constante |
| `index.html` / `script.js` / `style.css` | Carrinho, drawer, checkout e tela do Pix |

> O WhatsApp (FAB e botões) foi **mantido** — agora também é o canal de envio de comprovante.
