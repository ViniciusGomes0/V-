# Auditoria de segurança do V+

Feita em 12/12/2026, seguindo um checklist de AppSec (segredos, autenticação, injeção, APIs,
headers, configuração da Vercel, dependências e privacidade), e revisada em 27/12/2026, já com login,
API, banco e app de TV. O V+ é hoje:

- **Site:** arquivos estáticos na Vercel (HTML/CSS/JS, sem framework e sem build).
- **API e banco:** uma função na Vercel (`api/`) e um PostgreSQL, para o login por código, os perfis, a
  biblioteca, a lista de addons e o painel admin (seção 6).
- **App Windows:** `VPlus.exe` com um servidor Node local em `127.0.0.1:4171` e atualizador automático pelo GitHub.
- **App de TV:** APK para TV box que abre o site em tela cheia e baixa as próprias atualizações.
- **Dados:** ficam no `localStorage` de cada aparelho; biblioteca, progresso e addons também são sincronizados com a conta.
- **Serviços externos:** Cinemeta (catálogo), Wikidata (títulos traduzidos), imagens do metahub, GitHub
  (atualizações) e os addons que cada pessoa instala.

## 1. Resumo

| | Nota |
|---|---|
| Antes da auditoria | **6,5 / 10** |
| Depois das correções | **8,5 / 10** |

As notas são da auditoria de 12/12, antes do login, da API e do app de TV; a revisão de 27/12 não deu nota nova.

Os 3 problemas mais urgentes encontrados em 12/12 (todos já corrigidos):

1. **Qualquer site podia fechar o app instalado** com um endereço malformado (`/%E0%A4%A`) ou um aviso falso de "janela fechada" (`/bye`).
2. **`hls.js` carregado de CDN sem versão fixa** (`hls.js@1`): se o pacote ou o CDN fosse comprometido, rodaria código no V+.
3. **Faltava Content-Security-Policy**, que é a segunda barreira contra XSS.

Os pontos principais da revisão de 27/12 (todos já corrigidos no código):

1. **Login e painel:** o limite de tentativas vale também para pedidos simultâneos, cada código 2FA serve uma
   única vez e "Sair" encerra a sessão no servidor.
2. **Sincronização:** um item inválido ou um aparelho com o relógio errado não trava mais a biblioteca.
3. **Aplicativos:** os apps de Windows e de TV conferem melhor quem faz o pedido e o que estão instalando.

As correções da API e do site valem a partir do deploy. As do servidor local chegam com um `VPlus.exe` novo, e
as do app de TV, com um APK novo: mantenha os apps atualizados.

O que continua dependendo de você está no checklist (seção 4). O ponto mais importante é proteger as contas do GitHub e da Vercel.

## 2. Vulnerabilidades encontradas

### Auditoria de 12/12/2026

| Severidade | Onde | Problema | O que um atacante conseguiria | Status |
|---|---|---|---|---|
| **Média** | `server.js` (`decodeURIComponent`) | Endereço com `%` malformado derrubava o servidor local | Um site qualquer, aberto no navegador, fecha o V+ com `<img src="http://127.0.0.1:4171/%E0%A4%A">` | ✅ Corrigido: responde 400 e nenhuma requisição derruba o app |
| **Média** | `public/js/player.js` | `hls.js` do jsDelivr com versão flutuante e sem verificação de integridade | Se o pacote fosse sequestrado, rodaria código no site e no app | ✅ Corrigido: hls.js 1.7.5 em `public/vendor/`, com hash sha512 conferido contra o npm |
| **Média** | `vercel.json`, `index.html` | Sem Content-Security-Policy | Se surgir um XSS no futuro, nada impede o script de rodar | ✅ Corrigido: CSP só permite scripts do próprio V+ (bloqueio testado) |
| **Baixa** | `server.js` (`/bye`) | Aviso de "janela fechada" aceito de qualquer origem | Outro site fecha o app | ✅ Corrigido: só aceita da própria janela (403 para outras origens) |
| **Baixa** | `server.js` | Sem checagem do cabeçalho Host (DNS rebinding) | Um domínio malicioso apontado para 127.0.0.1 conversa com o app como se fosse ele mesmo | ✅ Corrigido: só atende `127.0.0.1`/`localhost` (421 para o resto) |
| **Baixa** | `server.js` (`sendJSON`) | `Access-Control-Allow-Origin: *` em todas as rotas JSON do app | Outro site lê versão e estado de atualização do app | ✅ Corrigido: CORS liberado só no addon, que é obrigatório pelo protocolo |
| **Baixa** | `vercel.json` | Sem proteção contra iframe nem Permissions-Policy | Clickjacking (o site dentro de um iframe enganoso) | ✅ Corrigido: `frame-ancestors 'none'`, `X-Frame-Options: DENY`, Permissions-Policy, COOP |
| **Baixa** | `server.js` (modo dev) | Servidor de desenvolvimento escutava em toda a rede local | Outros aparelhos do Wi-Fi acessam o servidor de teste | ✅ Corrigido: escuta só em 127.0.0.1 (use `HOST=0.0.0.0` para liberar) |
| **Baixa** | `public/js/titles.js` | Busca no Wikidata montada como texto SPARQL | Quebrar a própria consulta (sem impacto em servidor nosso) | ✅ Corrigido: remove aspas, barras e caracteres de controle; limita a 100 caracteres |
| **Alta (risco de projeto)** | atualizador do app | O app confia no que estiver no repositório e nos releases do GitHub | Quem invadir sua conta do GitHub publica um `.exe` que roda no PC de todos os usuários | ⚠️ Mitigar: 2FA no GitHub agora; assinatura das atualizações como próximo passo |
| **Info** | `VPlus.exe` | Executável sem assinatura digital | Usuários se acostumam a clicar "Executar assim mesmo" | ⚠️ Só se resolve com certificado de assinatura de código (pago) |

### Revisão de 27/12/2026

| Onde | O que foi corrigido |
|---|---|
| API, login e painel | Cada tentativa é reservada no banco antes de conferir a senha ou o código, então o limite vale também para pedidos simultâneos. O login certo não gasta tentativa. |
| Painel, 2FA | Cada código de 6 dígitos é aceito uma única vez. |
| Painel, "Sair" | O cookie é encerrado também no servidor, não só apagado do navegador. |
| API, tamanho dos pedidos | O limite vale também quando a Vercel entrega o corpo já lido. |
| API, biblioteca e addons | Item inválido é ignorado sem impedir os outros; datas no futuro são limitadas; cada perfil guarda até 5.000 títulos. |
| API, aparelhos e perfis | O limite é contado com trava por usuário, dentro de uma transação. |
| App Windows, vídeo | Arquivo apagado, disco cheio ou conexão interrompida não fecham mais o app. |
| App Windows, rotas locais | Pedidos que o navegador marca como vindos de outro site são recusados. |
| App Windows, envio para TV | Só fala com o endereço da própria TV encontrada, não segue redirecionamentos e limita o tamanho das respostas. |
| Site, service worker | Respostas da API, do painel e as marcadas como `no-store` não ficam guardadas no aparelho. |
| App de TV, atualização | Antes de instalar, confere se o APK é do V+ TV, com a mesma assinatura e versão igual ou maior. |
| Deploy | Chaves, segredos e pastas de desenvolvimento ficam fora do que é enviado à Vercel. |

Os testes de `tools/test-api.js` e `tools/test-server.js` cobrem as correções da API, do servidor local e do
service worker (`npm test`). A do app de TV foi conferida no emulador (Android 11).

### Itens do checklist que estão OK

| Item | Resultado |
|---|---|
| Chaves, tokens ou senhas no código | ✅ Nenhum encontrado, nem no histórico completo do git |
| `.env` / `.vercel` versionados | ✅ Nunca foram commitados; os dois estão no `.gitignore` |
| Chave de TMDB/OMDb no front-end | ✅ Não se aplica (Cinemeta e Wikidata não usam chave) |
| XSS | ✅ Tudo que vem de addons, do Wikidata ou da URL passa por `esc()` / `safeUrl()`; nenhum `innerHTML` com dado cru. Os `onerror` inline das imagens viraram um listener, para a CSP poder ser rígida |
| Links externos | ✅ `target="_blank"` sempre com `rel="noopener noreferrer"`; só `http(s)` é aceito |
| SSRF | ✅ A API na Vercel não busca nenhuma URL vinda do usuário. No app de Windows, o servidor local busca o vídeo escolhido, só a pedido da própria janela |
| Path traversal no servidor local | ✅ Caminhos normalizados e presos à pasta do site |
| Atualizador | ✅ Só HTTPS; cada arquivo conferido pelo hash git; o `.exe` conferido por tamanho e sha256 antes da troca; rotas de atualização só aceitam a própria janela |
| HSTS / nosniff / Referrer-Policy | ✅ Já existiam (o HSTS vem da Vercel) |
| `console.log` com dados sensíveis | ✅ Nenhum no site |
| Dependências em produção | ✅ Só o `pg` (acesso ao PostgreSQL), usado pela API; o site e os apps não usam pacotes npm. As ferramentas de build estão fixadas (`postject@1.0.0-alpha.6`, `rcedit@5.0.2` com hash conferido) |

### Login, API e banco

Autenticação, sessões, limite de tentativas, CORS e consultas ao banco estão descritos na seção 6.
Cada rota de perfil, biblioteca e addons confere no servidor se o dado é do usuário da sessão. O navegador nunca
fala com o banco: só a API tem a `DATABASE_URL`. O V+ não recebe upload de arquivos.

## 3. Correções aplicadas

- `server.js`: `safeDecode()`, `try/catch` em volta de cada requisição, checagem de Host,
  `/bye` só da mesma origem, CORS só no addon, headers de segurança nos arquivos e dev só em 127.0.0.1.
- `vercel.json`: Content-Security-Policy, `frame-ancestors 'none'`, `X-Frame-Options`, Permissions-Policy e
  Cross-Origin-Opener-Policy.
- `public/index.html`: a mesma CSP em `<meta>`, para valer também dentro do app Windows.
- `public/vendor/hls-1.7.5.min.js`: hls.js local (licença em `hls.js-LICENSE.txt`).
- `public/js/app.js`: tratamento de imagem quebrada sem `onerror` inline.
- `public/js/titles.js`: busca no Wikidata com o texto higienizado.
- App Windows **1.0.2** com as correções do servidor local.

**A CSP permite**: scripts só do próprio V+; imagens, vídeos e conexões de qualquer `https` (cada
usuário instala os addons que quiser) e iframes `https` (YouTube e players de addons).
**A CSP bloqueia**: scripts de fora, scripts inline, `eval`, plugins e o site dentro de iframes de outros domínios.

## 4. Checklist manual (fora do código)

1. **Ative a verificação em duas etapas (2FA) no GitHub** (github.com → Settings → Password and authentication).
   O atualizador confia no seu repositório: essa é a proteção mais importante do projeto.
2. **Ative 2FA na conta da Vercel** (o próprio CLI da Vercel sugeriu).
3. **Restrinja o app da Vercel no GitHub** ao repositório V-: github.com → Settings → Applications →
   Vercel → Configure → *Only select repositories* → V-.
4. **Proteja a branch `main`** no GitHub (Settings → Branches → Add rule), exigindo pull request ou pelo
   menos bloqueando *force push*.
5. **Verifique a Deployment Protection da Vercel** (Project → Settings → Deployment Protection). Não há
   segredos nos deploys de preview, então é opcional.
6. **Política de privacidade (LGPD):** o servidor do V+ guarda o nome que você der a cada acesso, os perfis, a biblioteca
   com o progresso, os addons instalados e os aparelhos (seção 6). Além disso, ao usar o app, o navegador da pessoa conversa com Cinemeta, Wikidata, metahub e com os addons que ela
   instalar, e esses serviços veem o IP e o que é buscado ou assistido. Vale uma página curta explicando
   isso, principalmente se o V+ for divulgado.
7. **Addons de terceiros** são o maior risco para quem usa: eles veem o que a pessoa assiste, e streams
   de fontes não confiáveis podem levar a sites maliciosos. Instale só addons de fontes confiáveis.

## 5. Próximos passos recomendados

- **Assinar as atualizações:** gerar um par de chaves Ed25519, guardar a chave privada só no seu PC e
  fazer o app conferir a assinatura antes de instalar um `.exe` ou arquivos do site. Assim, mesmo com o
  GitHub invadido, ninguém consegue empurrar uma atualização falsa.
- **Certificado de assinatura de código** para o `VPlus.exe`, se o app for distribuído para muita gente.

## 6. Login por código (adicionado depois da auditoria)

O V+ passou a ter backend (`api/`) e banco PostgreSQL. O que foi feito e o que fica de fora:

| Tema | Como está |
|---|---|
| Código de acesso | 80 bits aleatórios (`crypto.randomInt`); no banco só o sha256. Quem vazar o banco não consegue entrar. |
| Tentativas | 10 códigos errados por IP a cada 15 min (429). Painel: 5 por IP a cada 15 min. Contador no banco, vale entre instâncias e para pedidos simultâneos. |
| Painel admin | Senha (scrypt) **e** código TOTP de 6 dígitos obrigatórios; cada código TOTP vale uma vez; cookie `HttpOnly`, `SameSite=Strict`, 8 h, assinado (HMAC) e encerrado no servidor ao sair. Sem as variáveis de ambiente o painel recusa tudo. |
| CSRF / CORS | Rotas do painel só aceitam `application/json` e não liberam CORS. Rotas do usuário usam token `Bearer` (sem cookie) e liberam CORS só para o próprio site e `localhost` (app de Windows). |
| Injeção | Todas as consultas usam parâmetros (`$1`, `$2`…); testado com `' OR 1=1 --` e `drop table`. O painel monta a tela com `textContent`, nunca `innerHTML` com dados. |
| Aparelhos | Token aleatório por aparelho (hash no banco). Bloquear, vencer, trocar o código ou desconectar derruba a sessão no próximo sinal (até ~1 min). |
| Privacidade | Não se guarda e-mail, senha nem telefone de usuários. O IP só entra no limitador, como HMAC. |

**Limite importante:** o V+ continua sendo um cliente estático que busca catálogos e vídeos direto no Cinemeta e nos
addons de cada pessoa; nada disso passa pelo seu servidor. Por isso o login controla **quem usa o V+ oficial**
(contas, limite de aparelhos, contador online), mas não impede alguém técnico de copiar o site e removê-lo.
Para bloquear de verdade seria preciso servir o conteúdo pelo backend.

**Atenção ao operar:**

- Guarde a senha e o 2FA do painel: quem entrar nele controla todos os acessos. Faça backup da chave do 2FA.
- `DATABASE_URL` e `APP_SECRET` só existem na Vercel; nunca vão para o GitHub.
- Trocar `APP_SECRET` só desloga você do painel; os códigos dos usuários não dependem dele.
