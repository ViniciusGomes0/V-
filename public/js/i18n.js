// Idiomas do V+. Trocar de idioma recarrega a página com tudo traduzido:
// interface, nomes das linhas do Início, títulos dos filmes (via Wikidata) e busca.

const STORAGE_KEY = 'vplus.lang';

export const LANGS = [
    { code: 'pt-BR', label: 'Português (BR)', short: 'PT', wikidata: ['pt-br', 'pt'], search: 'pt' },
    { code: 'en', label: 'English', short: 'EN', wikidata: ['en'], search: 'en' },
    { code: 'es', label: 'Español', short: 'ES', wikidata: ['es'], search: 'es' }
];

function detect() {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (LANGS.some((l) => l.code === saved)) return saved;
    const nav = (navigator.language || 'pt-BR').toLowerCase();
    if (nav.startsWith('pt')) return 'pt-BR';
    if (nav.startsWith('es')) return 'es';
    if (nav.startsWith('en')) return 'en';
    return 'pt-BR';
}

export const lang = detect();
export const langInfo = LANGS.find((l) => l.code === lang);

export function setLang(code) {
    localStorage.setItem(STORAGE_KEY, code);
    location.reload();
}

// ---------------------------------------------------------------------------
// Textos. Chaves terminadas em "Html" contêm marcação (só texto nosso, nunca de addons).
// ---------------------------------------------------------------------------
const STRINGS = {
    'pt-BR': {
        'nav.home': 'Início', 'nav.library': 'Biblioteca', 'nav.addons': 'Addons',
        'install.long': 'Instale nosso app', 'install.short': 'Instalar',
        'install.unavailable': 'Instalador indisponível no momento.',
        'install.done': 'V+ instalado! Abra pelo ícone na tela inicial.',
        'search.placeholder': 'Buscar filmes e séries', 'lang.label': 'Idioma',
        'dialog.ok': 'Entendi',
        'dialog.windows.title': 'Baixando o V+ para Windows',
        'dialog.windows.1Html': 'Abra o arquivo <strong>VPlus.exe</strong> quando o download terminar.',
        'dialog.windows.2Html': 'Se aparecer “O Windows protegeu o computador”, clique em <strong>Mais informações</strong> e depois em <strong>Executar assim mesmo</strong>. O aviso aparece porque o app não tem assinatura digital.',
        'dialog.windows.3Html': 'O V+ se instala sozinho, cria um atalho na Área de Trabalho e no Menu Iniciar e abre numa janela própria.',
        'dialog.ios.title': 'Instalar o V+ no iPhone/iPad',
        'dialog.ios.1Html': 'Abra este site no <strong>Safari</strong>.',
        'dialog.ios.2Html': 'Toque em <strong>Compartilhar</strong> (o quadrado com a seta para cima).',
        'dialog.ios.3Html': 'Escolha <strong>Adicionar à Tela de Início</strong> e toque em <strong>Adicionar</strong>.',
        'dialog.ios.note': 'O V+ aparece na tela inicial com o ícone dele e abre em tela cheia, como um app.',
        'dialog.android.title': 'Instalar o V+ no celular',
        'dialog.android.1Html': 'Abra este site no <strong>Chrome</strong>.',
        'dialog.android.2Html': 'Toque no menu <strong>⋮</strong> no canto superior direito.',
        'dialog.android.3Html': 'Escolha <strong>Instalar app</strong> (ou <strong>Adicionar à tela inicial</strong>).',
        'dialog.android.note': 'O V+ aparece entre os seus apps, com o ícone dele, e abre em tela cheia.',
        'update.ready': 'Atualização do V+ pronta.', 'update.appReady': 'Nova versão do V+ ({v}) pronta.',
        'update.restart': 'Reiniciar para atualizar', 'update.restarting': 'Reiniciando…', 'update.later': 'Depois',
        'update.apkTitle': 'Atualizar o app V+ TV', 'update.apkSub': 'A versão {v} do app está pronta. Aperte Atualizar e depois confirme em Instalar.', 'update.apkGo': 'Atualizar', 'update.apkDownloading': 'Baixando… {p}%', 'update.apkWaiting': 'Aguarde…', 'update.apkPermission': 'Só desta vez: ative a opção do V+ TV na tela que abriu. A TV vai fechar o app: abra o V+ TV de novo e a instalação continua sozinha.', 'update.apkInstalling': 'Na próxima tela, aperte → e depois OK em Instalar.', 'update.apkError': 'Não deu para baixar. Confira a internet e tente de novo.',
        'update.tvModal': 'Clique em Reiniciar para atualizar', 'update.tvModalSub': 'Uma nova versão do V+ está pronta.', 'update.exitApp': 'Sair do app', 'update.restartShort': 'Reiniciar',
        'update.tvApp': 'Nova versão do app V+ TV ({v}). Para instalar: abra o Downloader e digite vplus-sage.vercel.app/tv',
        'update.notBack': 'O V+ não voltou sozinho. Abra pelo atalho.', 'update.failed': 'Não foi possível aplicar a atualização.',
        'card.watched': 'Assistido', 'row.loadFailed': 'Falhou ao carregar: {e}', 'row.noResults': 'Nenhum resultado.',
        'type.movie': 'Filmes', 'type.series': 'Séries', 'type.channel': 'Canais', 'type.tv': 'TV',
        'continue.title': 'Continuar assistindo', 'continue.of': '{a} de {b}', 'continue.left': 'faltam {t}', 'continue.next': 'Próximo: {ep}', 'continue.nextBadge': 'Próximo episódio', 'continue.play': 'Continuar assistindo', 'continue.playVia': 'Continuar assistindo via {a}', 'continue.details': 'Ver detalhes', 'continue.episodes': 'Episódios', 'continue.otherSource': 'Outra fonte', 'continue.finding': 'Procurando o próximo episódio em {a}…', 'continue.noStream': 'Não achei esse episódio em {a}. Escolha uma fonte.', 'continue.addonGone': 'O addon {a} foi removido. Escolha outra fonte.', 'continue.findingAny': 'Procurando uma fonte…', 'continue.noStreamAny': 'Nenhuma fonte tocável encontrada. Escolha uma.', 'streams.lastUsed': 'Último usado', 'common.remove': 'Remover',
        'ep.short': 'T{s} · E{e}', 'ep.tiny': 'T{s} E{e}',
        'empty.noAddons': 'Nenhum addon instalado.', 'empty.install': 'Instalar addons', 'loading.addons': 'Carregando addons…',
        'search.resultsFor': 'Resultados para "{q}"', 'search.prompt': 'Busque um filme ou série',
        'player.invalid': 'Link de player inválido.', 'common.back': 'Voltar',
        'library.title': 'Biblioteca', 'library.empty': 'Sua biblioteca está vazia. Use “Adicionar à biblioteca” na página de um título.',
        'addons.title': 'Addons', 'addons.install': 'Instalar', 'addons.installing': 'Instalando…',
        
        'addons.saveTest': 'Salvar e testar', 'addons.online': 'Online', 'addons.offline': 'Offline: streams de torrent ficam indisponíveis',
        'addons.checking': 'Testando…', 'addons.localData': 'Dados locais', 'addons.reset': 'Restaurar addons padrão',
        'addons.cinemetaWarn': 'Sem o Cinemeta não há metadados para ids IMDb',
        'addons.confirmRemove': 'Remover o addon "{name}"?', 'addons.confirmReset': 'Voltar para os addons padrão (Cinemeta + V+ Filmes Abertos + FenixFlix)?',
        'addons.already': 'Este addon já está instalado.', 'addons.manifestFailed': 'Não foi possível carregar o manifest: {e}',
        'addons.installed': 'Addon "{name}" instalado.', 'addons.urlHttp': 'A URL precisa ser http(s).', 'addons.timeout': 'não respondeu a tempo',
        'addons.urlManifest': 'A URL do addon precisa terminar em /manifest.json.', 'addons.invalidManifest': 'Manifest inválido: faltam id/name.',
        'meta.none': 'Nenhum addon instalado forneceu metadados para este título.', 'meta.director': 'Direção', 'meta.cast': 'Elenco',
        'meta.inLibrary': '✓ Na biblioteca', 'meta.addLibrary': '+ Adicionar à biblioteca', 'play.watch': 'Assistir', 'play.resume': 'Continuar de {t}', 'play.finding': 'Procurando a melhor fonte…', 'play.retry': 'Tentar de novo', 'player.connecting': 'Conectando à fonte…', 'player.connectingSlow': 'Esta fonte está demorando para responder. Testando outra ao mesmo tempo…', 'player.retry': 'Tentar de novo', 'player.gaveUp': 'Nenhuma das fontes testadas respondeu a tempo.', 'next.in': 'Próximo episódio em {s}', 'tv.ended': 'Terminou na TV', 'tv.stoppedOnTv': 'A TV parou o vídeo.', 'tv.cut': 'A fonte caiu no meio do filme.', 'play.none': 'Nenhuma fonte disponível', 'play.otherSources': 'Outras fontes', 'play.hideSources': 'Esconder fontes', 'player.autoSwitch': 'Essa fonte não tocou, tentando {s}…', 'meta.source': 'Metadados: {a}',
        'episodes.title': 'Episódios', 'episodes.specials': 'Especiais', 'episodes.season': 'Temporada {n}', 'episodes.watched': ' · ✓ assistido',
        'streams.title': 'Streams', 'streams.pickEpisode': 'Escolha um episódio para ver os streams.', 'common.loading': 'Carregando…',
        'streams.none': 'Nenhum addon instalado fornece streams para este título.', 'streams.error': 'Erro: {e}', 'streams.empty': 'Sem streams.',
        'streams.needsServer': 'Requer streaming server online', 'streams.unsupported': 'Tipo de stream não suportado no protótipo',
        'kind.external': 'Externo', 'kind.archive': 'Arquivo',
        'player.preparing': 'Preparando stream…', 'player.external': 'Este stream abre fora do app.', 'player.openExternal': 'Abrir link externo',
        'player.externalUnsupported': 'Link externo não suportado neste dispositivo.', 'player.failed': 'Não foi possível reproduzir.',
        'player.converting': 'Convertendo o vídeo para aparecer aqui…', 'player.convertingSub': 'Esta fonte está em HEVC/x265, 10 bits ou 4K. O V+ converte no seu PC enquanto toca (na primeira vez baixa o conversor).', 'player.noPicture': 'Esta fonte só toca o som aqui (tela preta).', 'player.noPictureSub': 'O vídeo está num formato que este aparelho não mostra (geralmente HEVC/x265, 10 bits ou 4K) e o addon não tem outra fonte que sirva. Escolha outra fonte (de preferência 1080p ou 720p, x264).', 'player.noPictureSwitch': 'Essa fonte veio sem imagem, trocando para {s}…', 'player.openTvPlayer': 'Abrir no player da TV', 'player.noTvPlayer': 'Nenhum player de vídeo encontrado na TV. Escolha outra fonte.', 'streams.savedTitle': 'Continuar na fonte de antes', 'streams.tvHeavy': 'Pode tocar só o som aqui', 'kbd.space': 'Espaço', 'kbd.del': 'Apagar', 'kbd.clear': 'Limpar', 'kbd.search': 'Buscar', 'kbd.ok': 'Pronto', 'player.otherStream': 'Escolher outro stream', 'player.slowSwitch': 'Fonte lenta, trocando para {s}…', 'player.slowNoAlt': 'Fonte lenta e não há outra no addon. Tente escolher outro stream.', 'player.errNetwork': 'erro de rede', 'player.errDecode': 'erro de decodificação',
        'player.errFormat': 'formato não suportado', 'player.errUnknown': 'erro desconhecido', 'player.resuming': 'Retomando de {t}', 'player.mutedAutoplay': 'Começou sem som: aperte qualquer tecla ou clique para ligar o som',
        'player.peers': 'Conectando aos peers…', 'player.torrentNeedsServer': 'Streams de torrent precisam do streaming server online (veja a página Addons).',
        'player.kindUnsupported': 'Tipo de stream "{k}" ainda não suportado no protótipo.', 'player.httpOnly': 'Só URLs http(s) são suportadas no navegador.',
        'player.subFailed': 'Não foi possível carregar a legenda ({e})', 'player.via': 'via {a}', 'next.label': 'Próximo episódio', 'next.finding': 'Procurando o próximo episódio…', 'next.none': 'Não achei fonte para o próximo episódio. Escolha uma.', 'next.close': 'Fechar',
        'pc.play': 'Reproduzir', 'pc.pause': 'Pausar', 'pc.back10': 'Voltar 10 segundos', 'pc.fwd10': 'Avançar 10 segundos',
        'pc.mute': 'Silenciar', 'pc.seek': 'Posição do vídeo', 'pc.volume': 'Volume', 'pc.fullscreen': 'Tela cheia',
        'pc.exitFullscreen': 'Sair da tela cheia', 'pc.subtitles': 'Legendas', 'pc.subsOff': 'Legendas desligadas', 'pc.speed': 'Velocidade',
        'tv.button': "Enviar para smart TV (DLNA)", 'tv.title': "Enviar para a TV", 'tv.searching': "Procurando TVs na sua rede…", 'tv.none': "Nenhuma TV encontrada.", 'tv.noneHelp': "Confira se a TV está ligada, na mesma rede Wi-Fi deste PC e com o compartilhamento de mídia (AllShare/DLNA) ativo.", 'tv.pick': "Escolha a TV. Ela pode pedir para você confirmar com \"Permitir\".", 'tv.searchAgain': "Procurar de novo", 'tv.close': "Fechar", 'tv.noStream': "Espere o vídeo começar antes de enviar para a TV.", 'tv.downloading': "Baixando o conversor de vídeo (só na primeira vez): {p}%", 'tv.preparingMB': "Convertendo… {mb} MB prontos. A TV é chamada assim que houver um trecho.", 'tv.preparing': "Preparando o vídeo para a TV…", 'tv.switching': "Fonte lenta ({x}× a velocidade do filme): trocando sozinho para outra fonte (1080p) na TV…", 'tv.slowNoAlt': "A fonte está chegando devagar ({x}×) e não achei outra fonte neste addon: a TV pode parar para carregar.", 'tv.sendingNew': "Mandando a nova fonte para a TV…", 'tv.preparingSec': "Juntando uma folga antes de chamar a TV: {s} de {n} s prontos…", 'tv.slow': "A fonte deste filme está chegando devagar ({x}× a velocidade do filme): a TV vai parar para carregar. Pare e escolha outra fonte (mais seeds, ou 1080p em vez de 4K).", 'tv.playing': "Tocando na TV {tv}", 'tv.paused': "Pausado na TV {tv}", 'tv.error': "Não deu certo: {e}", 'tv.modeTranscode': "Convertendo o vídeo para um formato que a TV aceita (usa o processador do PC).", 'tv.modeCopy': "O vídeo já está num formato que a TV aceita: só repassando.", 'tv.firewall': "Se o Windows perguntar, permita o V+ em redes privadas. O PC precisa ficar ligado enquanto você assiste.", 'tv.pause': "Pausar", 'tv.resume': "Continuar", 'tv.stop': "Parar", 'tv.hide': "Esconder", 'tv.stopped': "Envio para a TV encerrado",
        'pc.cast': 'Transmitir para a TV', 'pc.casting': 'Transmitindo para a TV', 'pc.castConnecting': 'Conectando à TV…', 'pc.castEnded': 'Transmissão encerrada', 'pc.castFailed': 'Não foi possível transmitir este vídeo para a TV',
        'pc.live': 'AO VIVO', 'pc.speedFlash': 'Velocidade {x}', 'pc.volumeFlash': 'Volume {n}%', 'pc.muted': 'Sem som', 'pc.unmuted': 'Som ligado',
        'row.inTheaters': 'Nos cinemas e já disponível', 'row.trendingMovies': 'Filmes em alta', 'row.newMovies': 'Lançamentos de filmes {year}', 'row.trendingSeries': 'Séries em alta',
        'row.newSeries': 'Lançamentos de séries {year}', 'row.spiderman': 'Homem-Aranha', 'row.action': 'Ação', 'row.comedy': 'Comédia',
        'row.comedySeries': 'Séries de comédia', 'row.avengers': 'Vingadores', 'row.horror': 'Terror', 'row.animation': 'Animação',
        'row.harryPotter': 'Harry Potter', 'row.scifi': 'Ficção científica', 'row.crimeSeries': 'Séries policiais', 'row.starWars': 'Star Wars',
        'row.romance': 'Romance', 'row.thriller': 'Suspense', 'row.batman': 'Batman', 'row.family': 'Para a família', 'row.reality': 'Reality shows',
        'row.fastFurious': 'Velozes e Furiosos', 'row.drama': 'Drama', 'row.dramaSeries': 'Séries de drama', 'row.jurassic': 'Jurassic Park',
        'row.fantasy': 'Fantasia', 'row.documentary': 'Documentários', 'row.toyStory': 'Toy Story', 'row.crime': 'Crime',
        'row.animatedSeries': 'Séries de animação', 'row.johnWick': 'John Wick', 'row.scifiSeries': 'Séries de ficção científica',
        'row.topMovies': 'Filmes mais bem avaliados', 'row.topSeries': 'Séries mais bem avaliadas',
        'row.popular': 'Populares', 'row.new': 'Lançamentos', 'row.featured': 'Destaques',
        'search.localized': 'Títulos em português',
        'genres.title': 'Gêneros', 'genres.more': 'Mostrar mais',
        'genre.Action': 'Ação', 'genre.Comedy': 'Comédia', 'genre.Thriller': 'Suspense', 'genre.Horror': 'Terror', 'genre.Drama': 'Drama', 'genre.Romance': 'Romance', 'genre.Sci-Fi': 'Ficção científica', 'genre.Fantasy': 'Fantasia', 'genre.Adventure': 'Aventura', 'genre.Animation': 'Animação', 'genre.Crime': 'Crime', 'genre.Mystery': 'Mistério', 'genre.Family': 'Para a família', 'genre.Documentary': 'Documentários', 'genre.Reality-TV': 'Reality shows', 'genre.War': 'Guerra', 'genre.History': 'História', 'genre.Biography': 'Biografia', 'genre.Western': 'Faroeste', 'genre.Sport': 'Esportes', 'genre.Talk-Show': 'Talk shows', 'genre.Game-Show': 'Game shows'
    },
    en: {
        'nav.home': 'Home', 'nav.library': 'Library', 'nav.addons': 'Add-ons',
        'install.long': 'Install our app', 'install.short': 'Install',
        'install.unavailable': 'Installer unavailable right now.',
        'install.done': 'V+ installed! Open it from your home screen.',
        'search.placeholder': 'Search movies and series', 'lang.label': 'Language',
        'dialog.ok': 'Got it',
        'dialog.windows.title': 'Downloading V+ for Windows',
        'dialog.windows.1Html': 'Open <strong>VPlus.exe</strong> when the download finishes.',
        'dialog.windows.2Html': 'If you see “Windows protected your PC”, click <strong>More info</strong> and then <strong>Run anyway</strong>. The warning appears because the app is not digitally signed.',
        'dialog.windows.3Html': 'V+ installs itself, creates shortcuts on the Desktop and Start Menu, and opens in its own window.',
        'dialog.ios.title': 'Install V+ on iPhone/iPad',
        'dialog.ios.1Html': 'Open this site in <strong>Safari</strong>.',
        'dialog.ios.2Html': 'Tap <strong>Share</strong> (the square with an arrow pointing up).',
        'dialog.ios.3Html': 'Choose <strong>Add to Home Screen</strong> and tap <strong>Add</strong>.',
        'dialog.ios.note': 'V+ appears on your home screen with its icon and opens full screen, like an app.',
        'dialog.android.title': 'Install V+ on your phone',
        'dialog.android.1Html': 'Open this site in <strong>Chrome</strong>.',
        'dialog.android.2Html': 'Tap the <strong>⋮</strong> menu in the top-right corner.',
        'dialog.android.3Html': 'Choose <strong>Install app</strong> (or <strong>Add to Home screen</strong>).',
        'dialog.android.note': 'V+ shows up with your apps, with its own icon, and opens full screen.',
        'update.ready': 'V+ update ready.', 'update.appReady': 'New V+ version ({v}) ready.',
        'update.restart': 'Restart to update', 'update.restarting': 'Restarting…', 'update.later': 'Later',
        'update.apkTitle': 'Update the V+ TV app', 'update.apkSub': 'App version {v} is ready. Press Update, then confirm Install.', 'update.apkGo': 'Update', 'update.apkDownloading': 'Downloading… {p}%', 'update.apkWaiting': 'Please wait…', 'update.apkPermission': 'Just this once: turn on the V+ TV option on the screen that opened. The TV will close the app: open V+ TV again and the install continues by itself.', 'update.apkInstalling': 'On the next screen, press → and then OK on Install.', 'update.apkError': "Couldn't download. Check the internet and try again.",
        'update.tvModal': 'Click Restart to update', 'update.tvModalSub': 'A new version of V+ is ready.', 'update.exitApp': 'Exit app', 'update.restartShort': 'Restart',
        'update.tvApp': 'New V+ TV app version ({v}). To install: open Downloader and type vplus-sage.vercel.app/tv',
        'update.notBack': 'V+ did not come back on its own. Open it from the shortcut.', 'update.failed': 'Could not apply the update.',
        'card.watched': 'Watched', 'row.loadFailed': 'Failed to load: {e}', 'row.noResults': 'No results.',
        'type.movie': 'Movies', 'type.series': 'Series', 'type.channel': 'Channels', 'type.tv': 'TV',
        'continue.title': 'Continue watching', 'continue.of': '{a} of {b}', 'continue.left': '{t} left', 'continue.next': 'Next: {ep}', 'continue.nextBadge': 'Next episode', 'continue.play': 'Continue watching', 'continue.playVia': 'Continue watching via {a}', 'continue.details': 'See details', 'continue.episodes': 'Episodes', 'continue.otherSource': 'Other source', 'continue.finding': 'Looking for the next episode on {a}…', 'continue.noStream': 'Could not find this episode on {a}. Pick a source.', 'continue.addonGone': 'The addon {a} was removed. Pick another source.', 'continue.findingAny': 'Looking for a source…', 'continue.noStreamAny': 'No playable source found. Pick one.', 'streams.lastUsed': 'Last used', 'common.remove': 'Remove',
        'ep.short': 'S{s} · E{e}', 'ep.tiny': 'S{s} E{e}',
        'empty.noAddons': 'No add-ons installed.', 'empty.install': 'Install add-ons', 'loading.addons': 'Loading add-ons…',
        'search.resultsFor': 'Results for "{q}"', 'search.prompt': 'Search for a movie or series',
        'player.invalid': 'Invalid player link.', 'common.back': 'Back',
        'library.title': 'Library', 'library.empty': 'Your library is empty. Use “Add to library” on a title page.',
        'addons.title': 'Add-ons', 'addons.install': 'Install', 'addons.installing': 'Installing…',
        
        'addons.saveTest': 'Save and test', 'addons.online': 'Online', 'addons.offline': 'Offline: torrent streams are unavailable',
        'addons.checking': 'Testing…', 'addons.localData': 'Local data', 'addons.reset': 'Restore default add-ons',
        'addons.cinemetaWarn': 'Without Cinemeta there is no metadata for IMDb ids',
        'addons.confirmRemove': 'Remove the add-on "{name}"?', 'addons.confirmReset': 'Go back to the default add-ons (Cinemeta + V+ Filmes Abertos + FenixFlix)?',
        'addons.already': 'This add-on is already installed.', 'addons.manifestFailed': 'Could not load the manifest: {e}',
        'addons.installed': 'Add-on "{name}" installed.', 'addons.urlHttp': 'The URL must be http(s).', 'addons.timeout': 'did not respond in time',
        'addons.urlManifest': 'The add-on URL must end with /manifest.json.', 'addons.invalidManifest': 'Invalid manifest: missing id/name.',
        'meta.none': 'No installed add-on provided metadata for this title.', 'meta.director': 'Director', 'meta.cast': 'Cast',
        'meta.inLibrary': '✓ In library', 'meta.addLibrary': '+ Add to library', 'play.watch': 'Play', 'play.resume': 'Resume from {t}', 'play.finding': 'Finding the best source…', 'play.retry': 'Try again', 'player.connecting': 'Connecting to the source…', 'player.connectingSlow': 'This source is slow to respond. Trying another one at the same time…', 'player.retry': 'Try again', 'player.gaveUp': 'None of the sources tried responded in time.', 'next.in': 'Next episode in {s}', 'tv.ended': 'Finished on the TV', 'tv.stoppedOnTv': 'The TV stopped the video.', 'tv.cut': 'The source dropped mid-film.', 'play.none': 'No source available', 'play.otherSources': 'Other sources', 'play.hideSources': 'Hide sources', 'player.autoSwitch': 'That source did not play, trying {s}…', 'meta.source': 'Metadata: {a}',
        'episodes.title': 'Episodes', 'episodes.specials': 'Specials', 'episodes.season': 'Season {n}', 'episodes.watched': ' · ✓ watched',
        'streams.title': 'Streams', 'streams.pickEpisode': 'Pick an episode to see its streams.', 'common.loading': 'Loading…',
        'streams.none': 'No installed add-on provides streams for this title.', 'streams.error': 'Error: {e}', 'streams.empty': 'No streams.',
        'streams.needsServer': 'Requires the streaming server online', 'streams.unsupported': 'Stream type not supported in the prototype',
        'kind.external': 'External', 'kind.archive': 'Archive',
        'player.preparing': 'Preparing stream…', 'player.external': 'This stream opens outside the app.', 'player.openExternal': 'Open external link',
        'player.externalUnsupported': 'External link not supported on this device.', 'player.failed': 'Could not play this stream.',
        'player.converting': 'Converting the video so it shows here…', 'player.convertingSub': 'This source is HEVC/x265, 10-bit or 4K. V+ converts it on your PC while it plays (the first time it downloads the converter).', 'player.noPicture': 'This source only plays sound here (black screen).', 'player.noPictureSub': 'The video uses a format this device can\'t show (usually HEVC/x265, 10-bit or 4K) and the add-on has no other source that works. Pick another source (1080p or 720p, x264).', 'player.noPictureSwitch': 'That source had no picture, switching to {s}…', 'player.openTvPlayer': 'Open in TV player', 'player.noTvPlayer': 'No video player found on this TV. Pick another source.', 'streams.savedTitle': 'Keep the source you used', 'streams.tvHeavy': 'May play sound only here', 'kbd.space': 'Space', 'kbd.del': 'Delete', 'kbd.clear': 'Clear', 'kbd.search': 'Search', 'kbd.ok': 'Done', 'player.otherStream': 'Choose another stream', 'player.slowSwitch': 'Slow source, switching to {s}…', 'player.slowNoAlt': 'Slow source and no other one in the addon. Try picking another stream.', 'player.errNetwork': 'network error', 'player.errDecode': 'decoding error',
        'player.errFormat': 'unsupported format', 'player.errUnknown': 'unknown error', 'player.resuming': 'Resuming from {t}', 'player.mutedAutoplay': 'Started muted: press any key or click to turn the sound on',
        'player.peers': 'Connecting to peers…', 'player.torrentNeedsServer': 'Torrent streams need the streaming server online (see the Add-ons page).',
        'player.kindUnsupported': 'Stream type "{k}" is not supported in the prototype yet.', 'player.httpOnly': 'Only http(s) URLs are supported in the browser.',
        'player.subFailed': 'Could not load the subtitle ({e})', 'player.via': 'via {a}', 'next.label': 'Next episode', 'next.finding': 'Finding the next episode…', 'next.none': 'No source found for the next episode. Pick one.', 'next.close': 'Close',
        'pc.play': 'Play', 'pc.pause': 'Pause', 'pc.back10': 'Back 10 seconds', 'pc.fwd10': 'Forward 10 seconds',
        'pc.mute': 'Mute', 'pc.seek': 'Video position', 'pc.volume': 'Volume', 'pc.fullscreen': 'Full screen',
        'pc.exitFullscreen': 'Exit full screen', 'pc.subtitles': 'Subtitles', 'pc.subsOff': 'Subtitles off', 'pc.speed': 'Speed',
        'tv.button': "Send to smart TV (DLNA)", 'tv.title': "Send to TV", 'tv.searching': "Looking for TVs on your network…", 'tv.none': "No TV found.", 'tv.noneHelp': "Make sure the TV is on, on the same Wi-Fi network as this PC, and has media sharing (AllShare/DLNA) enabled.", 'tv.pick': "Pick the TV. It may ask you to confirm with \"Allow\".", 'tv.searchAgain': "Search again", 'tv.close': "Close", 'tv.noStream': "Wait for the video to start before sending it to the TV.", 'tv.downloading': "Downloading the video converter (first time only): {p}%", 'tv.preparingMB': "Converting… {mb} MB ready. The TV is called as soon as there is a chunk.", 'tv.preparing': "Preparing the video for the TV…", 'tv.switching': "Slow source ({x}× the movie's speed): switching to another source (1080p) on the TV…", 'tv.slowNoAlt': "The source is arriving slowly ({x}×) and this addon has no other source: the TV may stop to buffer.", 'tv.sendingNew': "Sending the new source to the TV…", 'tv.preparingSec': "Building a buffer before calling the TV: {s} of {n} s ready…", 'tv.slow': "This movie's source is arriving slowly ({x}× the movie's speed): the TV will stop to buffer. Stop and pick another source (more seeds, or 1080p instead of 4K).", 'tv.playing': "Playing on TV {tv}", 'tv.paused': "Paused on TV {tv}", 'tv.error': "It did not work: {e}", 'tv.modeTranscode': "Converting the video to a format the TV supports (uses the PC processor).", 'tv.modeCopy': "The video is already in a format the TV supports: just passing it through.", 'tv.firewall': "If Windows asks, allow V+ on private networks. The PC must stay on while you watch.", 'tv.pause': "Pause", 'tv.resume': "Resume", 'tv.stop': "Stop", 'tv.hide': "Hide", 'tv.stopped': "Stopped sending to TV",
        'pc.cast': 'Cast to TV', 'pc.casting': 'Casting to TV', 'pc.castConnecting': 'Connecting to TV…', 'pc.castEnded': 'Casting ended', 'pc.castFailed': 'Could not cast this video to the TV',
        'pc.live': 'LIVE', 'pc.speedFlash': 'Speed {x}', 'pc.volumeFlash': 'Volume {n}%', 'pc.muted': 'Muted', 'pc.unmuted': 'Sound on',
        'row.inTheaters': 'In theaters, already available', 'row.trendingMovies': 'Trending movies', 'row.newMovies': 'New movies {year}', 'row.trendingSeries': 'Trending series',
        'row.newSeries': 'New series {year}', 'row.spiderman': 'Spider-Man', 'row.action': 'Action', 'row.comedy': 'Comedy',
        'row.comedySeries': 'Comedy series', 'row.avengers': 'Avengers', 'row.horror': 'Horror', 'row.animation': 'Animation',
        'row.harryPotter': 'Harry Potter', 'row.scifi': 'Sci-Fi', 'row.crimeSeries': 'Crime series', 'row.starWars': 'Star Wars',
        'row.romance': 'Romance', 'row.thriller': 'Thriller', 'row.batman': 'Batman', 'row.family': 'Family', 'row.reality': 'Reality shows',
        'row.fastFurious': 'Fast & Furious', 'row.drama': 'Drama', 'row.dramaSeries': 'Drama series', 'row.jurassic': 'Jurassic Park',
        'row.fantasy': 'Fantasy', 'row.documentary': 'Documentaries', 'row.toyStory': 'Toy Story', 'row.crime': 'Crime',
        'row.animatedSeries': 'Animated series', 'row.johnWick': 'John Wick', 'row.scifiSeries': 'Sci-Fi series',
        'row.topMovies': 'Top rated movies', 'row.topSeries': 'Top rated series',
        'row.popular': 'Popular', 'row.new': 'New', 'row.featured': 'Featured',
        'search.localized': 'Titles in English',
        'genres.title': 'Genres', 'genres.more': 'Show more',
        'genre.Action': 'Action', 'genre.Comedy': 'Comedy', 'genre.Thriller': 'Thriller', 'genre.Horror': 'Horror', 'genre.Drama': 'Drama', 'genre.Romance': 'Romance', 'genre.Sci-Fi': 'Sci-Fi', 'genre.Fantasy': 'Fantasy', 'genre.Adventure': 'Adventure', 'genre.Animation': 'Animation', 'genre.Crime': 'Crime', 'genre.Mystery': 'Mystery', 'genre.Family': 'Family', 'genre.Documentary': 'Documentaries', 'genre.Reality-TV': 'Reality shows', 'genre.War': 'War', 'genre.History': 'History', 'genre.Biography': 'Biography', 'genre.Western': 'Western', 'genre.Sport': 'Sports', 'genre.Talk-Show': 'Talk shows', 'genre.Game-Show': 'Game shows'
    },
    es: {
        'nav.home': 'Inicio', 'nav.library': 'Biblioteca', 'nav.addons': 'Complementos',
        'install.long': 'Instala nuestra app', 'install.short': 'Instalar',
        'install.unavailable': 'Instalador no disponible en este momento.',
        'install.done': '¡V+ instalado! Ábrelo desde la pantalla de inicio.',
        'search.placeholder': 'Buscar películas y series', 'lang.label': 'Idioma',
        'dialog.ok': 'Entendido',
        'dialog.windows.title': 'Descargando V+ para Windows',
        'dialog.windows.1Html': 'Abre el archivo <strong>VPlus.exe</strong> cuando termine la descarga.',
        'dialog.windows.2Html': 'Si aparece “Windows protegió su PC”, haz clic en <strong>Más información</strong> y luego en <strong>Ejecutar de todas formas</strong>. El aviso aparece porque la app no tiene firma digital.',
        'dialog.windows.3Html': 'V+ se instala solo, crea accesos directos en el Escritorio y en el menú Inicio y se abre en su propia ventana.',
        'dialog.ios.title': 'Instalar V+ en iPhone/iPad',
        'dialog.ios.1Html': 'Abre este sitio en <strong>Safari</strong>.',
        'dialog.ios.2Html': 'Toca <strong>Compartir</strong> (el cuadrado con la flecha hacia arriba).',
        'dialog.ios.3Html': 'Elige <strong>Agregar a inicio</strong> y toca <strong>Agregar</strong>.',
        'dialog.ios.note': 'V+ aparece en la pantalla de inicio con su icono y se abre en pantalla completa, como una app.',
        'dialog.android.title': 'Instalar V+ en el móvil',
        'dialog.android.1Html': 'Abre este sitio en <strong>Chrome</strong>.',
        'dialog.android.2Html': 'Toca el menú <strong>⋮</strong> en la esquina superior derecha.',
        'dialog.android.3Html': 'Elige <strong>Instalar app</strong> (o <strong>Agregar a la pantalla principal</strong>).',
        'dialog.android.note': 'V+ aparece entre tus apps, con su propio icono, y se abre en pantalla completa.',
        'update.ready': 'Actualización de V+ lista.', 'update.appReady': 'Nueva versión de V+ ({v}) lista.',
        'update.restart': 'Reiniciar para actualizar', 'update.restarting': 'Reiniciando…', 'update.later': 'Después',
        'update.apkTitle': 'Actualizar la app V+ TV', 'update.apkSub': 'La versión {v} de la app está lista. Pulsa Actualizar y luego confirma Instalar.', 'update.apkGo': 'Actualizar', 'update.apkDownloading': 'Descargando… {p}%', 'update.apkWaiting': 'Espera…', 'update.apkPermission': 'Solo esta vez: activa la opción de V+ TV en la pantalla que se abrió. La TV cerrará la app: ábrela de nuevo y la instalación sigue sola.', 'update.apkInstalling': 'En la siguiente pantalla, pulsa → y luego OK en Instalar.', 'update.apkError': 'No se pudo descargar. Revisa internet e inténtalo de nuevo.',
        'update.tvModal': 'Haz clic en Reiniciar para actualizar', 'update.tvModalSub': 'Hay una nueva versión de V+ lista.', 'update.exitApp': 'Salir de la app', 'update.restartShort': 'Reiniciar',
        'update.tvApp': 'Nueva versión de la app V+ TV ({v}). Para instalarla: abre Downloader y escribe vplus-sage.vercel.app/tv',
        'update.notBack': 'V+ no volvió solo. Ábrelo desde el acceso directo.', 'update.failed': 'No se pudo aplicar la actualización.',
        'card.watched': 'Visto', 'row.loadFailed': 'Error al cargar: {e}', 'row.noResults': 'Sin resultados.',
        'type.movie': 'Películas', 'type.series': 'Series', 'type.channel': 'Canales', 'type.tv': 'TV',
        'continue.title': 'Seguir viendo', 'continue.of': '{a} de {b}', 'continue.left': 'quedan {t}', 'continue.next': 'Siguiente: {ep}', 'continue.nextBadge': 'Siguiente episodio', 'continue.play': 'Seguir viendo', 'continue.playVia': 'Seguir viendo vía {a}', 'continue.details': 'Ver detalles', 'continue.episodes': 'Episodios', 'continue.otherSource': 'Otra fuente', 'continue.finding': 'Buscando el siguiente episodio en {a}…', 'continue.noStream': 'No encontré este episodio en {a}. Elige una fuente.', 'continue.addonGone': 'El addon {a} fue eliminado. Elige otra fuente.', 'continue.findingAny': 'Buscando una fuente…', 'continue.noStreamAny': 'No se encontró una fuente reproducible. Elige una.', 'streams.lastUsed': 'Último usado', 'common.remove': 'Quitar',
        'ep.short': 'T{s} · E{e}', 'ep.tiny': 'T{s} E{e}',
        'empty.noAddons': 'No hay complementos instalados.', 'empty.install': 'Instalar complementos', 'loading.addons': 'Cargando complementos…',
        'search.resultsFor': 'Resultados para "{q}"', 'search.prompt': 'Busca una película o serie',
        'player.invalid': 'Enlace de reproductor no válido.', 'common.back': 'Volver',
        'library.title': 'Biblioteca', 'library.empty': 'Tu biblioteca está vacía. Usa “Agregar a la biblioteca” en la página de un título.',
        'addons.title': 'Complementos', 'addons.install': 'Instalar', 'addons.installing': 'Instalando…',
        
        'addons.saveTest': 'Guardar y probar', 'addons.online': 'En línea', 'addons.offline': 'Sin conexión: los streams de torrent no están disponibles',
        'addons.checking': 'Probando…', 'addons.localData': 'Datos locales', 'addons.reset': 'Restaurar complementos por defecto',
        'addons.cinemetaWarn': 'Sin Cinemeta no hay metadatos para ids de IMDb',
        'addons.confirmRemove': '¿Quitar el complemento "{name}"?', 'addons.confirmReset': '¿Volver a los complementos por defecto (Cinemeta + V+ Filmes Abertos + FenixFlix)?',
        'addons.already': 'Este complemento ya está instalado.', 'addons.manifestFailed': 'No se pudo cargar el manifest: {e}',
        'addons.installed': 'Complemento "{name}" instalado.', 'addons.urlHttp': 'La URL debe ser http(s).', 'addons.timeout': 'no respondió a tiempo',
        'addons.urlManifest': 'La URL del complemento debe terminar en /manifest.json.', 'addons.invalidManifest': 'Manifest no válido: faltan id/name.',
        'meta.none': 'Ningún complemento instalado proporcionó metadatos para este título.', 'meta.director': 'Dirección', 'meta.cast': 'Reparto',
        'meta.inLibrary': '✓ En la biblioteca', 'meta.addLibrary': '+ Agregar a la biblioteca', 'play.watch': 'Ver', 'play.resume': 'Seguir desde {t}', 'play.finding': 'Buscando la mejor fuente…', 'play.retry': 'Reintentar', 'player.connecting': 'Conectando con la fuente…', 'player.connectingSlow': 'Esta fuente tarda en responder. Probando otra al mismo tiempo…', 'player.retry': 'Reintentar', 'player.gaveUp': 'Ninguna de las fuentes probadas respondió a tiempo.', 'next.in': 'Siguiente episodio en {s}', 'tv.ended': 'Terminó en la TV', 'tv.stoppedOnTv': 'La TV detuvo el video.', 'tv.cut': 'La fuente se cayó a mitad de la película.', 'play.none': 'No hay fuente disponible', 'play.otherSources': 'Otras fuentes', 'play.hideSources': 'Ocultar fuentes', 'player.autoSwitch': 'Esa fuente no funcionó, probando {s}…', 'meta.source': 'Metadatos: {a}',
        'episodes.title': 'Episodios', 'episodes.specials': 'Especiales', 'episodes.season': 'Temporada {n}', 'episodes.watched': ' · ✓ visto',
        'streams.title': 'Streams', 'streams.pickEpisode': 'Elige un episodio para ver sus streams.', 'common.loading': 'Cargando…',
        'streams.none': 'Ningún complemento instalado ofrece streams para este título.', 'streams.error': 'Error: {e}', 'streams.empty': 'Sin streams.',
        'streams.needsServer': 'Requiere el servidor de streaming en línea', 'streams.unsupported': 'Tipo de stream no compatible en el prototipo',
        'kind.external': 'Externo', 'kind.archive': 'Archivo',
        'player.preparing': 'Preparando stream…', 'player.external': 'Este stream se abre fuera de la app.', 'player.openExternal': 'Abrir enlace externo',
        'player.externalUnsupported': 'Enlace externo no compatible en este dispositivo.', 'player.failed': 'No se pudo reproducir.',
        'player.converting': 'Convirtiendo el vídeo para que se vea aquí…', 'player.convertingSub': 'Esta fuente está en HEVC/x265, 10 bits o 4K. V+ la convierte en tu PC mientras se reproduce (la primera vez descarga el conversor).', 'player.noPicture': 'Esta fuente solo reproduce el sonido aquí (pantalla negra).', 'player.noPictureSub': 'El video está en un formato que este dispositivo no muestra (normalmente HEVC/x265, 10 bits o 4K) y el addon no tiene otra fuente que sirva. Elige otra fuente (1080p o 720p, x264).', 'player.noPictureSwitch': 'Esa fuente no tenía imagen, cambiando a {s}…', 'player.openTvPlayer': 'Abrir en el reproductor de la TV', 'player.noTvPlayer': 'No hay reproductor de video en la TV. Elige otra fuente.', 'streams.savedTitle': 'Seguir con la fuente de antes', 'streams.tvHeavy': 'Puede sonar sin imagen aquí', 'kbd.space': 'Espacio', 'kbd.del': 'Borrar', 'kbd.clear': 'Limpiar', 'kbd.search': 'Buscar', 'kbd.ok': 'Listo', 'player.otherStream': 'Elegir otro stream', 'player.slowSwitch': 'Fuente lenta, cambiando a {s}…', 'player.slowNoAlt': 'Fuente lenta y no hay otra en el addon. Prueba elegir otro stream.', 'player.errNetwork': 'error de red', 'player.errDecode': 'error de decodificación',
        'player.errFormat': 'formato no compatible', 'player.errUnknown': 'error desconocido', 'player.resuming': 'Reanudando desde {t}', 'player.mutedAutoplay': 'Empezó sin sonido: pulsa cualquier tecla o haz clic para activarlo',
        'player.peers': 'Conectando con los peers…', 'player.torrentNeedsServer': 'Los streams de torrent necesitan el servidor de streaming en línea (ver la página Complementos).',
        'player.kindUnsupported': 'El tipo de stream "{k}" aún no es compatible en el prototipo.', 'player.httpOnly': 'En el navegador solo se admiten URLs http(s).',
        'player.subFailed': 'No se pudo cargar el subtítulo ({e})', 'player.via': 'vía {a}', 'next.label': 'Siguiente episodio', 'next.finding': 'Buscando el siguiente episodio…', 'next.none': 'No encontré fuente para el siguiente episodio. Elige una.', 'next.close': 'Cerrar',
        'pc.play': 'Reproducir', 'pc.pause': 'Pausar', 'pc.back10': 'Retroceder 10 segundos', 'pc.fwd10': 'Avanzar 10 segundos',
        'pc.mute': 'Silenciar', 'pc.seek': 'Posición del video', 'pc.volume': 'Volumen', 'pc.fullscreen': 'Pantalla completa',
        'pc.exitFullscreen': 'Salir de pantalla completa', 'pc.subtitles': 'Subtítulos', 'pc.subsOff': 'Subtítulos desactivados', 'pc.speed': 'Velocidad',
        'tv.button': "Enviar a smart TV (DLNA)", 'tv.title': "Enviar a la TV", 'tv.searching': "Buscando TVs en tu red…", 'tv.none': "No se encontró ninguna TV.", 'tv.noneHelp': "Verifica que la TV esté encendida, en la misma red Wi-Fi que este PC y con el uso compartido de medios (AllShare/DLNA) activado.", 'tv.pick': "Elige la TV. Puede pedirte que confirmes con \"Permitir\".", 'tv.searchAgain': "Buscar de nuevo", 'tv.close': "Cerrar", 'tv.noStream': "Espera a que empiece el video antes de enviarlo a la TV.", 'tv.downloading': "Descargando el conversor de video (solo la primera vez): {p}%", 'tv.preparingMB': "Convirtiendo… {mb} MB listos. La TV se llama en cuanto haya un fragmento.", 'tv.preparing': "Preparando el video para la TV…", 'tv.switching': "Fuente lenta ({x}× la velocidad de la película): cambiando sola a otra fuente (1080p) en la TV…", 'tv.slowNoAlt': "La fuente llega lenta ({x}×) y este addon no tiene otra: la TV puede detenerse a cargar.", 'tv.sendingNew': "Enviando la nueva fuente a la TV…", 'tv.preparingSec': "Juntando margen antes de llamar a la TV: {s} de {n} s listos…", 'tv.slow': "La fuente de esta película llega lenta ({x}× la velocidad de la película): la TV se detendrá a cargar. Detén y elige otra fuente (más seeds, o 1080p en vez de 4K).", 'tv.playing': "Reproduciendo en la TV {tv}", 'tv.paused': "En pausa en la TV {tv}", 'tv.error': "No funcionó: {e}", 'tv.modeTranscode': "Convirtiendo el video a un formato compatible con la TV (usa el procesador del PC).", 'tv.modeCopy': "El video ya está en un formato compatible: solo se reenvía.", 'tv.firewall': "Si Windows lo pregunta, permite V+ en redes privadas. El PC debe seguir encendido mientras ves.", 'tv.pause': "Pausar", 'tv.resume': "Continuar", 'tv.stop': "Detener", 'tv.hide': "Ocultar", 'tv.stopped': "Envío a la TV finalizado",
        'pc.cast': 'Transmitir a la TV', 'pc.casting': 'Transmitiendo a la TV', 'pc.castConnecting': 'Conectando con la TV…', 'pc.castEnded': 'Transmisión finalizada', 'pc.castFailed': 'No se pudo transmitir este video a la TV',
        'pc.live': 'EN VIVO', 'pc.speedFlash': 'Velocidad {x}', 'pc.volumeFlash': 'Volumen {n}%', 'pc.muted': 'Sin sonido', 'pc.unmuted': 'Sonido activado',
        'row.inTheaters': 'En cines y ya disponible', 'row.trendingMovies': 'Películas en tendencia', 'row.newMovies': 'Estrenos de películas {year}', 'row.trendingSeries': 'Series en tendencia',
        'row.newSeries': 'Estrenos de series {year}', 'row.spiderman': 'Spider-Man', 'row.action': 'Acción', 'row.comedy': 'Comedia',
        'row.comedySeries': 'Series de comedia', 'row.avengers': 'Vengadores', 'row.horror': 'Terror', 'row.animation': 'Animación',
        'row.harryPotter': 'Harry Potter', 'row.scifi': 'Ciencia ficción', 'row.crimeSeries': 'Series policiacas', 'row.starWars': 'Star Wars',
        'row.romance': 'Romance', 'row.thriller': 'Suspenso', 'row.batman': 'Batman', 'row.family': 'En familia', 'row.reality': 'Reality shows',
        'row.fastFurious': 'Rápidos y furiosos', 'row.drama': 'Drama', 'row.dramaSeries': 'Series de drama', 'row.jurassic': 'Jurassic Park',
        'row.fantasy': 'Fantasía', 'row.documentary': 'Documentales', 'row.toyStory': 'Toy Story', 'row.crime': 'Crimen',
        'row.animatedSeries': 'Series animadas', 'row.johnWick': 'John Wick', 'row.scifiSeries': 'Series de ciencia ficción',
        'row.topMovies': 'Películas mejor valoradas', 'row.topSeries': 'Series mejor valoradas',
        'row.popular': 'Populares', 'row.new': 'Estrenos', 'row.featured': 'Destacados',
        'search.localized': 'Títulos en español',
        'genres.title': 'Géneros', 'genres.more': 'Mostrar más',
        'genre.Action': 'Acción', 'genre.Comedy': 'Comedia', 'genre.Thriller': 'Suspenso', 'genre.Horror': 'Terror', 'genre.Drama': 'Drama', 'genre.Romance': 'Romance', 'genre.Sci-Fi': 'Ciencia ficción', 'genre.Fantasy': 'Fantasía', 'genre.Adventure': 'Aventura', 'genre.Animation': 'Animación', 'genre.Crime': 'Crimen', 'genre.Mystery': 'Misterio', 'genre.Family': 'En familia', 'genre.Documentary': 'Documentales', 'genre.Reality-TV': 'Reality shows', 'genre.War': 'Guerra', 'genre.History': 'Historia', 'genre.Biography': 'Biografía', 'genre.Western': 'Western', 'genre.Sport': 'Deportes', 'genre.Talk-Show': 'Talk shows', 'genre.Game-Show': 'Concursos'
    }
};

/** Texto traduzido; {vars} são substituídas. Cai para pt-BR e depois para a própria chave. */
export function t(key, vars = {}) {
    const s = STRINGS[lang]?.[key] ?? STRINGS['pt-BR'][key] ?? key;
    return s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? `{${k}}`));
}

/** Traduz o HTML estático da página (atributos data-i18n*). */
export function applyStaticTranslations(root = document) {
    document.documentElement.lang = lang;
    root.querySelectorAll('[data-i18n]').forEach((el) => {
        const key = el.dataset.i18n;
        if (key.endsWith('Html')) el.innerHTML = t(key);
        else el.textContent = t(key);
    });
    root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder)));
    root.querySelectorAll('[data-i18n-aria]').forEach((el) => el.setAttribute('aria-label', t(el.dataset.i18nAria)));
}

/** Data no formato do idioma escolhido. */
export const formatDate = (d) => d.toLocaleDateString(lang);
