# Auditoria de segurança do V+

Feita em 12/12/2026, seguindo um checklist de AppSec (segredos, autenticação, injeção, APIs,
headers, configuração da Vercel, dependências e privacidade), adaptado ao que o V+ é hoje:

- **Site:** 100% estático na Vercel (HTML/CSS/JS, sem framework, sem build, sem API Routes, sem banco).
- **App Windows:** `VPlus.exe` com um servidor Node local em `127.0.0.1:4171` e atualizador automático pelo GitHub.
- **Sem login:** os dados (addons, biblioteca, progresso, idioma) ficam no `localStorage` de cada aparelho.
- **Serviços externos:** Cinemeta (catálogo), Wikidata (títulos traduzidos), imagens do metahub, GitHub
  (atualizações) e os addons que cada pessoa instala.

## 1. Resumo

| | Nota |
|---|---|
| Antes da auditoria | **6,5 / 10** |
| Depois das correções | **8,5 / 10** |

Os 3 problemas mais urgentes encontrados (todos já corrigidos):

1. **Qualquer site podia fechar o app instalado** com um endereço malformado (`/%E0%A4%A`) ou um aviso falso de "janela fechada" (`/bye`).
2. **`hls.js` carregado de CDN sem versão fixa** (`hls.js@1`): se o pacote ou o CDN fosse comprometido, rodaria código no V+.
3. **Faltava Content-Security-Policy**, que é a segunda barreira contra XSS.

O que continua dependendo de você está no checklist (seção 4). O ponto mais importante é proteger as contas do GitHub e da Vercel.

## 2. Vulnerabilidades encontradas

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

### Itens do checklist que estão OK

| Item | Resultado |
|---|---|
| Chaves, tokens ou senhas no código | ✅ Nenhum encontrado, nem no histórico completo do git |
| `.env` / `.vercel` versionados | ✅ Nunca foram commitados; `.vercel` está no `.gitignore` |
| Chave de TMDB/OMDb no front-end | ✅ Não se aplica (Cinemeta e Wikidata não usam chave) |
| XSS | ✅ Tudo que vem de addons, do Wikidata ou da URL passa por `esc()` / `safeUrl()`; nenhum `innerHTML` com dado cru. Os `onerror` inline das imagens viraram um listener, para a CSP poder ser rígida |
| Links externos | ✅ `target="_blank"` sempre com `rel="noopener noreferrer"`; só `http(s)` é aceito |
| SSRF | ✅ Não há servidor que busque URL vinda do usuário (a Vercel só serve arquivos) |
| Path traversal no servidor local | ✅ Caminhos normalizados e presos à pasta do site |
| Atualizador | ✅ Só HTTPS; cada arquivo conferido pelo hash git; o `.exe` conferido por tamanho e sha256 antes da troca; rotas de atualização só aceitam a própria janela |
| HSTS / nosniff / Referrer-Policy | ✅ Já existiam (o HSTS vem da Vercel) |
| `console.log` com dados sensíveis | ✅ Nenhum no site |
| Dependências em produção | ✅ Nenhuma via npm; `npm audit` não se aplica. As ferramentas de build estão fixadas (`postject@1.0.0-alpha.6`, `rcedit@5.0.2` com hash conferido) |

### Itens que não se aplicam (sem login, sem banco, sem API)

Autenticação, IDOR, RLS/regras de banco, cookies de sessão/JWT, uploads, validação de formulários
no servidor, rate limiting, mensagens de erro de API e variáveis de ambiente da Vercel.
**Quando entrar login** (Supabase, por exemplo), esses itens passam a ser obrigatórios, com RLS
ativo em todas as tabelas e a chave `service_role` nunca no front.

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
6. **Política de privacidade (LGPD):** o V+ não coleta dados pessoais em servidor próprio. Ainda assim, ao
   usar o app, o navegador da pessoa conversa com Cinemeta, Wikidata, metahub e com os addons que ela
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
| Tentativas | 10 códigos errados por IP a cada 15 min (429). Painel: 5 por IP a cada 15 min. Contador no banco, vale entre instâncias. |
| Painel admin | Senha (scrypt) **e** código TOTP de 6 dígitos obrigatórios; cookie `HttpOnly`, `SameSite=Strict`, 8 h, assinado (HMAC). Sem as variáveis de ambiente o painel recusa tudo. |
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
