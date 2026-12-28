# V+ — protótipo de cliente compatível com addons do Stremio

**Site:** https://vplus-sage.vercel.app · **App para Windows:** [VPlus.exe](https://github.com/ViniciusGomes0/V-/releases/latest/download/VPlus.exe)

Cliente web sem dependências que implementa o **protocolo de addons do Stremio**
(veja `../STREMIO-ENGENHARIA-REVERSA.md`). Funciona com qualquer addon que sirva
`/manifest.json` + `/{resource}/{type}/{id}.json` com CORS.

## Rodar

```powershell
node prototipo/server.js
```

Abra http://localhost:4170. Requer Node 18+ e nenhum `npm install`.

## Publicar na Vercel

O site é 100% estático: a Vercel serve a pasta `public/`, incluindo o addon de demonstração em `public/addon/`.
O `VPlus.exe` fica no GitHub Releases, porque tem 89 MB e consumiria a banda da Vercel.

**1. Subir o código para o GitHub.** Coloque no repositório só a pasta `prototipo/` (não envie `stremio-src/`).
O `.gitignore` já deixa `dist/` e `build/` de fora.

```powershell
cd prototipo
git init
git add .
git commit -m "V+"
git branch -M main
git remote add origin https://github.com/SEU_USUARIO/vplus.git
git push -u origin main
```

Crie o repositório vazio em github.com/new antes do `push`.

**2. Publicar o instalador.** Gere o exe com `node build-app.js`. No GitHub, abra **Releases → Draft a new release**,
crie a tag `v1.0.0`, anexe `dist/VPlus.exe` e publique.

**3. Apontar o botão para o release.** Em `public/app-info.json`:

```json
{ "app": "vplus", "desktop": false, "installerUrl": "https://github.com/SEU_USUARIO/vplus/releases/latest/download/VPlus.exe" }
```

Faça commit e push. O link `releases/latest/download/VPlus.exe` sempre aponta para o release mais novo.
Enquanto o campo estiver vazio, o botão mostra "Instalador indisponível".

**4. Criar o projeto na Vercel.** Em vercel.com, use **Add New → Project → Import** e escolha o repositório.
Framework: **Other**. Se o repositório for a pasta `V+` inteira, defina **Root Directory = `prototipo`**.
O `vercel.json` já configura a pasta `public/` e o CORS do addon. Clique em **Deploy**.

**5. Domínio (opcional).** Em **Settings → Domains**, adicione o domínio e crie no registrador os registros DNS que a Vercel mostrar.
Configure o domínio antes de divulgar o link: addons e biblioteca ficam salvos por endereço.

Cada `git push` gera um novo deploy automaticamente.

## Login por código e painel administrativo

Ninguém cria conta nem informa e-mail: **você gera um código no painel** (`/admin/`) e envia para a pessoa.
Ela cola o código no site ou no app e entra. O painel mostra quantos usuários estão online agora.

```
site / VPlus.exe ──► /api (função serverless na Vercel) ──► PostgreSQL (Neon, Supabase…)
                         ▲
              /admin/ (senha + código 2FA)
```

- **Código:** `VP-XXXX-XXXX-XXXX-XXXX` (80 bits aleatórios). O banco guarda só o hash; o código aparece **uma vez**, na hora de gerar.
- **Aparelhos:** cada código vale em N aparelhos (padrão 2). Entrar de novo no mesmo aparelho não gasta vaga. Aparelho sem sinal por 30 dias libera a vaga.
- **Online:** o site/app manda um sinal a cada minuto; quem mandou nos últimos 3 minutos conta como online.
- **No painel você pode:** gerar, bloquear/liberar, renovar (+30 dias), trocar o código, desconectar aparelhos e excluir.
- **Sem internet:** o app já logado abre por até 3 dias desde a última confirmação do servidor.

### Configurar (uma vez)

1. Crie um banco PostgreSQL grátis (ex.: [neon.tech](https://neon.tech)) e copie a *connection string*. As tabelas são criadas sozinhas no primeiro uso.
2. Gere os segredos do painel:
   ```powershell
   node tools/admin-setup.js
   ```
   Ele mostra a senha do painel, a chave do app autenticador (Google Authenticator/Authy) e as variáveis abaixo.
3. Na Vercel, em **Settings → Environment Variables**, cadastre:

   | Variável | Valor |
   |---|---|
   | `DATABASE_URL` | connection string do PostgreSQL |
   | `APP_SECRET` | sorteado pelo `admin-setup.js` (assina o cookie do painel) |
   | `ADMIN_PASSWORD_HASH` | idem (hash scrypt da senha, nunca a senha) |
   | `ADMIN_TOTP_SECRET` | idem (chave do 2FA) |

4. Faça o deploy (`git push`) e abra `https://SEU-SITE/admin/`.

**Ver e mexer no banco pelo DBeaver:** crie uma conexão *PostgreSQL* com os dados da mesma *connection string*
(`postgresql://USUARIO:SENHA@HOST/BANCO?sslmode=require`): Host, Database, Username e Password, e na aba **SSL** use o modo `require`.
Você verá as tabelas `users` (acessos), `sessions` (aparelhos) e `attempts` (limite de tentativas).
No Neon, use o host **direto** (sem `-pooler`) no DBeaver e o host **com** `-pooler` na Vercel.

O app de Windows fala com `https://vplus-sage.vercel.app` (constante `REMOTE_API` em `public/js/auth.js`; se mudar de domínio, ajuste lá ou defina `apiBase` em `public/app-info.json`).

### Testar localmente (sem instalar PostgreSQL)

```powershell
npm install
node tools/dev-api.js      # site + API + painel em http://localhost:4180, com banco em memória
node tools/test-api.js     # 59 testes de ponta a ponta da API (login, limites, bloqueio, validade, rate limit…)
node tools/test-server.js  # 21 testes do servidor local do app de Windows e do service worker
npm test                   # os dois
```

Em desenvolvimento o painel usa a senha `admin-de-desenvolvimento` e a chave 2FA `JBSWY3DPEHPK3PXP`
(o código de 6 dígitos também é impresso no terminal a cada tentativa de login).

**Para adicionar filmes ao addon de demonstração**, edite a lista em `tools/build-addon.js`, rode
`node tools/build-addon.js` e faça commit dos arquivos gerados em `public/addon/`.

## Idiomas

O seletor ao lado de "Instale nosso app" troca entre **Português (BR)**, **English** e **Español**. A escolha fica salva no aparelho.

- **Interface e nomes das linhas:** `public/js/i18n.js`. Para acrescentar um idioma, copie um bloco de `STRINGS` e adicione-o em `LANGS`.
- **Títulos dos filmes e séries:** vêm do **Wikidata** (grátis, sem chave), pelo id do IMDb (`public/js/titles.js`).
  Ficam guardados no aparelho por 14 dias. Quando não há tradução, aparece o nome original.
- **Busca:** fora do inglês, a primeira linha de resultados vem do Wikidata no idioma escolhido (ex.: "homem-aranha", "vingadores").
- **Limites:** a sinopse continua em inglês, porque o Cinemeta só fornece inglês. Os pôsteres também continuam os originais.
  Para traduzir a sinopse e ter pôsteres localizados, o caminho é a API do TMDB, que exige uma chave grátis.

## No celular (PWA)

O site pode ser instalado como app no celular: abre em tela cheia, com o ícone do V+, e funciona sem internet com a última versão aberta.
O botão **"Instale nosso app"** (no celular aparece como **"Instalar"**) se adapta ao aparelho:

| Aparelho | O que o botão faz |
|---|---|
| Windows (navegador) | baixa o `VPlus.exe` |
| Android / Chrome no computador | abre a instalação nativa do navegador; se ela não estiver disponível, mostra o caminho pelo menu ⋮ → Instalar app |
| iPhone / iPad | mostra o passo a passo: Safari → Compartilhar → Adicionar à Tela de Início |
| Já instalado | o botão some |

Arquivos: `public/manifest.webmanifest`, `public/sw.js` (rede primeiro: cada deploy chega na hora;
sem internet, abre a cópia guardada) e os ícones `icon-maskable-512.png` e `apple-touch-icon.png`.

## Na TV box (BTV, Android TV)

O app **V+ TV** (`tv-app/`) é um APK pequeno que lê a fonte do vídeo (`SourceBridge.java`) e abre o site em tela cheia, já no **modo TV**:
tudo pelo controle remoto, sem mouse. Como ele só abre o site, cada deploy na Vercel chega na TV na hora.
Só é preciso gerar um APK novo se mudar o código Android (`tv-app/`).

**Instalar na TV (Downloader):** abra o Downloader, digite `vplus-sage.vercel.app/tv` e confirme.
Na primeira vez, a TV pede para permitir que o Downloader instale apps: aceite e escolha **Instalar**.
O V+ TV aparece na tela inicial da TV, com banner próprio.

**Controle remoto:** setas andam pelas capas, botões e episódios; OK abre; Voltar sobe um nível
(player → título → lista → Início → sair). No player: ←/→ voltam/avançam 10 s, OK pausa, ↑/↓ mostram a barra,
Voltar esconde a barra e, de novo, sai do vídeo. Os botões de mídia do controle (play/pause, avançar, voltar) também funcionam.
Num campo de texto (busca, código de acesso), OK abre o teclado da TV.

**Testar no PC:** abra o site com `?tv=1` (ex.: `http://localhost:4170/?tv=1`) e use as setas, Enter e Esc. `?tv=0` desliga.

**Gerar o APK:**

```powershell
node tools/build-tv.js          # mesma versão
node tools/build-tv.js 1.0.1    # versão nova (o número tem que subir a cada APK publicado)
```

Precisa do JDK 17+ e do Android SDK (`platforms/android-35` e `build-tools/35.0.0`) em
`%LOCALAPPDATA%\Android\Sdk`; não usa Gradle. O APK sai em `dist/VPlusTV.apk` e em `public/app/VPlusTV.apk`
(é esse que a Vercel serve em `/tv`). Faça commit e push do `public/app/VPlusTV.apk` para publicar.

> **Guarde uma cópia de `.local/vplus-tv.keystore` e `.local/vplus-tv-keystore.txt`.** É a chave que assina o app.
> Sem ela, a TV recusa instalar a atualização por cima, e quem já tem o app precisa desinstalar e instalar de novo.

O endereço que o app abre fica em `tv-app/res/values/strings.xml` (`site_url`). Se o domínio mudar, troque ali e gere o APK de novo.

## Atualização automática do app

O app instalado procura atualizações no GitHub (`repo` e `branch` em `public/app-info.json`):
15 segundos depois de abrir e depois a cada 30 minutos. Ele baixa em segundo plano e mostra o aviso
**"Reiniciar para atualizar"**. Se a pessoa clicar em "Depois", a atualização é aplicada na próxima vez que ela abrir o app.

| Você mudou… | O que fazer | O que acontece no app |
|---|---|---|
| O site (`public/`: telas, estilo, addon de demonstração) | só `git push` | baixa apenas os arquivos alterados, confere o hash git de cada um e recarrega a janela ao clicar no aviso |
| O `server.js` ou o próprio app | aumente `APP_VERSION` no `server.js`, rode `node build-app.js` e crie um release `vX.Y.Z` com o `VPlus.exe` | baixa o novo `.exe`, confere tamanho e sha256, troca o executável e reabre |

Requisitos: o repositório precisa ser **público**, porque o app consulta o GitHub sem login.
A API do GitHub permite 60 consultas por hora por IP sem login, e cada verificação usa 2 ou 3.
O site baixado fica em `%LOCALAPPDATA%\Programs\VPlus\web\`; o histórico das verificações vai para o `vplus.log`.

## App para Windows (botão "Instale nosso app")

```powershell
node prototipo/build-app.js
```

O comando gera `prototipo/dist/VPlus.exe` (cerca de 89 MB), um executável único com o Node, o `server.js` e
todos os arquivos de `public/` embutidos (Node Single Executable Applications + `postject`).
O botão no topo do site baixa esse arquivo de `/download/VPlus.exe`.

Ao abrir o `VPlus.exe`:
1. ele se copia para `%LOCALAPPDATA%\Programs\VPlus\` e cria o atalho **V+** na Área de Trabalho e no Menu Iniciar;
2. sobe o servidor em `127.0.0.1:4171`, ou em outra porta se essa estiver ocupada;
3. abre o app numa janela própria (Edge ou Chrome em modo `--app`, sem barra de endereço);
4. encerra quando a janela fecha, ou depois de 3 minutos sem atividade.

Dentro do app instalado, o botão some. Log: `%LOCALAPPDATA%\Programs\VPlus\vplus.log`.
Flags: `--portable` (roda sem instalar) e `--no-window` (só o servidor, para testes).
Para desinstalar, apague essa pasta e os dois atalhos **V+**.

O exe não tem assinatura digital, então o SmartScreen avisa na primeira execução
("Mais informações → Executar assim mesmo").

**Ícone:** desenhado em código por `tools/make-icon.js`, sem dependências. O build roda esse script e gera
`assets/vplus.ico` (16–256 px), usado no exe e nos atalhos, e `public/icon-192.png` / `icon-512.png`, usados como favicon e ícone da janela.
Para mudar cores ou formas, edite as constantes no topo do script e gere o build de novo. O ícone e os dados de versão
(nome "V+", versão lida do `APP_VERSION` do `server.js`) são gravados com o `rcedit` do Electron. O build confere o hash do
binário antes de usar.

## O que já funciona

| Recurso | Onde |
|---|---|
| Instalar/remover addons por URL (`https://…/manifest.json` ou `stremio://…`), persistido no navegador | `js/store.js`, tela Addons |
| Roteamento por `resource` + `types` + `idPrefixes`, igual ao stremio-core | `js/addons.js` → `supports()` |
| Board: todos os catálogos sem extra obrigatório, carregados em paralelo | `LoadBoard` |
| Busca: catálogos que declaram o extra `search` | `LoadSearch` |
| Detalhes: meta do primeiro addon que responde + streams de **todos** os addons, agrupados | `LoadDetail` |
| Séries: temporadas, episódios, streams por `tt…:temporada:episódio` | `SelectVideo` |
| Player: MP4/WebM, HLS (nativo ou hls.js), YouTube, iframe, link externo | `js/player.js` |
| Torrent via streaming server local (`POST /{hash}/create` → `/{hash}/{idx}`), com fallback para transcodificação `/hlsv2/…/master.m3u8` | `createTorrent()` |
| Legendas do stream e de addons `subtitles` (SRT → VTT no navegador) | `loadAddonSubtitles()` |
| Progresso, retomar de onde parou, "Continuar assistindo", assistido com 70% | `UpdateProgress` |
| Biblioteca local | `ToggleLibrary` |
| Eventos `player` (start/pause/stop) para addons que os declaram | `sendPlayerEvent()` |

## Addons padrão

- **Cinemeta** (`v3-cinemeta.strem.io`): metadados e catálogos com ids IMDb. É um serviço da Stremio: serve para desenvolver, mas um produto próprio deve ter um addon de metadados seu (por exemplo sobre a API do TMDB).
- **V+ Filmes Abertos** (`/addon/manifest.json`, arquivos estáticos gerados por `tools/build-addon.js`): addon de exemplo com filmes de licença aberta da Blender Foundation. Ele usa ids IMDb, então os metadados vêm do Cinemeta e os streams vêm daqui, o que demonstra a agregação entre addons.

## Arquitetura

```
public/js/
  addons.js   transporte HTTP, montagem de URL, roteamento, tipo de stream
  store.js    runtime Msg → update → effects (modelo do stremio-core)
  app.js      rotas por hash e telas (Board, Busca, Detalhe, Biblioteca, Addons)
  player.js   resolve o Stream numa URL tocável, legendas e progresso
  util.js     escape de HTML, validação de URL, patch de listas
server.js     arquivos estáticos + addon de exemplo
```

Todo dado vindo de addons passa por `esc()` / `safeUrl()` antes de ir para o DOM.

## Início do filme e próximo episódio

- **Ponte com a fonte (`/src/*`, só no app do Windows):** o player, o conversor e a TV leem o vídeo por uma conexão só com o host, guardada na memória, com leitura adiantada e reconexão. Quem está assistindo tem prioridade na internet; o resto espera.
- **Fonte que não responde:** depois de 10 s o player testa outra em paralelo e fica com a primeira que abrir. Se nenhuma abrir, avisa e oferece "Tentar de novo".
- **Próximo episódio:** o cartão aparece nos 30 s finais, com uma barra de 10 s que troca sozinha. Funciona também na TV box e quando o episódio está passando na TV por DLNA.

## Limitações conhecidas

- **Torrent**: precisa de um streaming server compatível em `127.0.0.1:11470` que aceite CORS da origem do app. O servidor oficial do Stremio só libera as origens dele, então nesta máquina ele aparece como "Offline". Para um produto próprio, o caminho é um servidor local aberto (webtorrent/torrent-stream + ffmpeg) com as mesmas rotas.
- RAR/ZIP/NZB e `magnet:` ficam desabilitados (dependem do servidor).
- Não tem conta nem sincronização na nuvem: biblioteca e addons ficam no `localStorage`.
- Não tem addons configuráveis com tela de configuração.
