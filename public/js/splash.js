// Abertura do V+: o "V" cai na tela, o "+" encaixa e toca o "tum… TUM" (som gerado aqui, sem arquivo).
// Enquanto isso o app carrega por baixo (veja warmBoard em store.js e o começo do app.js).
//
// • Script comum (não é módulo) logo depois do desenho no index.html: aparece antes de o resto baixar.
// • Uma vez por abertura do app: recarregar a página ou trocar de perfil não repete.
// • Fica no mínimo MIN_MS; se o app ainda não tem o que mostrar, espera por ele até MAX_MS.
// • Qualquer tecla/clique pula (sem "vazar" para a tela que está por baixo).
// • No site, o navegador pode bloquear som antes do primeiro clique: aí a abertura é muda.
(function () {
    var SEEN_KEY = 'vplus.splash';
    var MIN_MS = 2500;
    var MAX_MS = 7000;
    var EXIT_MS = 450;        // igual à animação splash-out do style.css
    var AUDIO_WAIT_MS = 300;  // espera o som ligar para imagem e som saírem juntos
    var HIT_V = 0.30;         // segundos: iguais aos atrasos das animações no style.css
    var HIT_PLUS = 0.74;

    var root = document.documentElement;
    var el = document.getElementById('splash');
    var seen = false;
    try {
        seen = sessionStorage.getItem(SEEN_KEY) === '1';
        sessionStorage.setItem(SEEN_KEY, '1');
    } catch (e) { /* sem armazenamento: mostra mesmo assim */ }
    if (!el || seen) {
        if (el) el.remove();
        window.vplusSplash = { done: Promise.resolve() };
        return;
    }

    var finish;
    window.vplusSplash = { done: new Promise(function (resolve) { finish = resolve; }) };
    root.classList.add('splash-on');

    var openedAt = Date.now();
    var startedAt = 0;
    var skipped = false;
    var leaving = false;
    var ctx = null;
    var master = null;

    // ---------- som ----------
    function thump(at, from, to, length, volume) {
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(from, at);
        osc.frequency.exponentialRampToValueAtTime(to, at + 0.13);
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(volume, at + 0.006);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
        osc.connect(gain);
        gain.connect(master);
        osc.start(at);
        osc.stop(at + length + 0.05);
    }

    function note(at, freq, type, attack, length, volume, output) {
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.type = type;
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(volume, at + attack);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
        osc.connect(gain);
        gain.connect(output);
        osc.start(at);
        osc.stop(at + length + 0.05);
    }

    function playSound(base) {
        master = ctx.createGain();
        master.gain.value = 0.55;
        var limiter = ctx.createDynamicsCompressor(); // duas batidas + acorde sem estourar a caixa da TV
        master.connect(limiter);
        limiter.connect(ctx.destination);

        thump(base + HIT_V, 160, 55, 0.42, 0.85);
        thump(base + HIT_V, 320, 110, 0.16, 0.3);   // alto-falante pequeno não toca o grave: isto dá o "corpo"
        thump(base + HIT_PLUS, 190, 46, 0.75, 1);
        thump(base + HIT_PLUS, 380, 92, 0.2, 0.4);

        // Acorde que abre junto com o "+": o filtro começa claro e vai fechando.
        var filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(3200, base + HIT_PLUS);
        filter.frequency.exponentialRampToValueAtTime(320, base + HIT_PLUS + 1.7);
        filter.connect(master);
        [110, 164.81, 220.6, 277.18, 329.63].forEach(function (f) {
            note(base + HIT_PLUS, f, 'sawtooth', 0.03, 1.9, 0.075, filter);
        });
        // Brilho do "+".
        note(base + HIT_PLUS + 0.05, 1318.5, 'sine', 0.008, 0.9, 0.07, master);
        note(base + HIT_PLUS + 0.13, 1975.5, 'sine', 0.008, 1.1, 0.05, master);
    }

    function closeAudio() {
        if (ctx && ctx.state !== 'closed') ctx.close().catch(function () {});
    }

    // ---------- entrada ----------
    function start(withSound) {
        if (startedAt || leaving) return;
        startedAt = Date.now();
        if (withSound) {
            try { playSound(ctx.currentTime + 0.02); } catch (e) { /* sem som: segue só a imagem */ }
        } else {
            closeAudio();
        }
        root.classList.add('splash-play');
    }

    var AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx && !document.hidden) {
        try {
            ctx = new AudioCtx();
            ctx.resume().then(function () { start(true); }, function () { start(false); });
        } catch (e) { ctx = null; }
    }
    setTimeout(function () { start(false); }, ctx ? AUDIO_WAIT_MS : 0);

    // ---------- saída ----------
    // Já existe o que mostrar: tela de código/perfis ou o Início (app.js marca app-ready).
    function appReady() {
        return root.classList.contains('app-ready') || !!document.querySelector('.auth-overlay');
    }

    function leave() {
        if (leaving) return;
        leaving = true;
        clearInterval(timer);
        root.classList.add('splash-out');
        if (skipped && master) {
            try { master.gain.setTargetAtTime(0, ctx.currentTime, 0.08); } catch (e) { /* já fechado */ }
        }
        setTimeout(function () {
            el.remove();
            root.classList.remove('splash-on', 'splash-play', 'splash-out');
            window.removeEventListener('keydown', onKey, true);
            finish();
        }, EXIT_MS);
        setTimeout(closeAudio, 2500); // deixa o fim do acorde soar
    }

    var timer = setInterval(function () {
        var age = Date.now() - (startedAt || openedAt);
        if (Date.now() - openedAt >= MAX_MS || ((skipped || age >= MIN_MS) && appReady())) leave();
    }, 80);

    function onKey(e) {
        // Atalhos do navegador (F5, Ctrl+R…) e volume continuam funcionando.
        if (e.ctrlKey || e.metaKey || e.altKey || /^(F\d+|Audio.*|Control|Shift|Alt|Meta)$/.test(e.key || '')) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat) skipped = true;
    }
    window.addEventListener('keydown', onKey, true);
    el.addEventListener('click', function () { skipped = true; });
})();
