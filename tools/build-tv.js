// Gera o app de TV box (BTV, Android TV): dist/VPlusTV.apk e public/app/VPlusTV.apk.
//
// Uso: node tools/build-tv.js            (a partir da pasta prototipo/)
//      node tools/build-tv.js 1.0.1      (nova versão: o número tem que subir a cada APK publicado)
//      node tools/build-tv.js --url http://10.0.2.2:4181/ --out C:/caminho/teste.apk
//                                        (APK de teste que abre outro endereço, ex.: o PC visto pelo emulador;
//                                         não mexe no APK publicado nem na versão)
//
// Precisa: JDK 17+ e o Android SDK (platforms;android-35 e build-tools;35.0.0) em
// %LOCALAPPDATA%\Android\Sdk ou em ANDROID_HOME. Não usa Gradle: chama aapt2, javac, d8,
// zipalign e apksigner direto. O APK fica com ~30 KB, porque o app só abre o site.
//
// A chave de assinatura fica em .local/vplus-tv.keystore (fora do git). GUARDE UMA CÓPIA:
// sem ela, a TV não aceita atualizar o app (tem que desinstalar e instalar de novo).

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { render, toPng, glyph, background } = require('./make-icon.js');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'tv-app');
const LOCAL = path.join(ROOT, '.local');
const KEYSTORE = path.join(LOCAL, 'vplus-tv.keystore');
const KEYINFO = path.join(LOCAL, 'vplus-tv-keystore.txt');
const OUT = [path.join(ROOT, 'dist', 'VPlusTV.apk'), path.join(ROOT, 'public', 'app', 'VPlusTV.apk')];
const VERSION_FILE = path.join(SRC, 'version.json');

// ---------- versão ----------
const args = process.argv.slice(2);
const option = (name) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : null; };
const TEST_URL = option('--url');
const TEST_OUT = option('--out');
// --inspect: APK de teste que o Chrome do PC consegue inspecionar (nunca publique um assim).
const INSPECT = args.includes('--inspect') && !!args.splice(args.indexOf('--inspect'), 1);
if (INSPECT && !TEST_OUT) fail('--inspect é só para teste: use junto com --url e --out.');
if (TEST_URL && !TEST_OUT) fail('Com --url, diga também onde salvar o APK de teste: --out caminho.apk');
const saved = fs.existsSync(VERSION_FILE) ? JSON.parse(fs.readFileSync(VERSION_FILE, 'utf8')) : { name: '1.0.0', code: 1 };
const asked = args[0];
if (asked && !/^\d+\.\d+\.\d+$/.test(asked)) fail(`Versão inválida: "${asked}". Use algo como 1.0.1.`);
const version = asked && asked !== saved.name ? { name: asked, code: saved.code + 1 } : saved;

// ---------- ferramentas ----------
const SDK = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk')]
    .find((p) => p && fs.existsSync(path.join(p, 'build-tools')));
if (!SDK) fail('Android SDK não encontrado. Instale "platforms;android-35" e "build-tools;35.0.0".');
const newest = (dir) => fs.readdirSync(dir).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop();
const BT = path.join(SDK, 'build-tools', newest(path.join(SDK, 'build-tools')));
const PLATFORM = path.join(SDK, 'platforms', newest(path.join(SDK, 'platforms')), 'android.jar');
const exe = (name) => path.join(BT, process.platform === 'win32' ? `${name}.exe` : name);
const JAVA_HOME = process.env.JAVA_HOME;
const jbin = (name) => (JAVA_HOME ? path.join(JAVA_HOME, 'bin', name) : name);

function run(cmd, args, opts = {}) {
    try {
        return execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', ...opts });
    } catch (e) {
        fail(`${path.basename(cmd)} falhou:\n${e.stdout || ''}${e.stderr || e.message}`);
    }
}
function fail(msg) {
    console.error(`✗ ${msg}`);
    process.exit(1);
}

// Pasta de trabalho sem acentos/espaços (algumas ferramentas do Android não gostam do "Área de Trabalho").
const WORK = path.join(os.tmpdir(), 'vplus-tv-build');
fs.rmSync(WORK, { recursive: true, force: true });
fs.mkdirSync(WORK, { recursive: true });
const w = (...p) => path.join(WORK, ...p);

// ---------- recursos: cópia + ícones desenhados ----------
fs.cpSync(path.join(SRC, 'res'), w('res'), { recursive: true });
fs.copyFileSync(path.join(SRC, 'AndroidManifest.xml'), w('AndroidManifest.xml'));
if (TEST_URL) {
    const strings = w('res', 'values', 'strings.xml');
    fs.writeFileSync(strings, fs.readFileSync(strings, 'utf8').replace(/(<string name="site_url"[^>]*>)[^<]*/, `$1${TEST_URL}`));
}

const ICON_SIZES = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
for (const [density, size] of Object.entries(ICON_SIZES)) {
    fs.mkdirSync(w('res', `mipmap-${density}`), { recursive: true });
    fs.writeFileSync(w('res', `mipmap-${density}`, 'ic_launcher.png'), toPng(size, render(size)));
}
fs.mkdirSync(w('res', 'drawable-xhdpi'), { recursive: true });
fs.writeFileSync(w('res', 'drawable-xhdpi', 'banner.png'), toPng(320, banner(320, 180), 180));

/** Banner da tela inicial da TV (320×180): as faixas roxas do logo de ponta a ponta e o "V+" no meio. */
function banner(width, height) {
    const SS = 4;
    const px = Buffer.alloc(width * height * 4);
    const side = height * 1.05;            // o desenho do ícone é um quadrado; usa a altura toda
    const ox = (width - side) / 2;
    const oy = (height - side) / 2;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            let r = 0, g = 0, b = 0;
            for (let sy = 0; sy < SS; sy++) {
                for (let sx = 0; sx < SS; sx++) {
                    const fx = x + (sx + 0.5) / SS;
                    const fy = y + (sy + 0.5) / SS;
                    const u = (fx - ox) / side;
                    const v = (fy - oy) / side;
                    const c = glyph(u, v) || background(fx / width, fy / height);
                    r += c[0]; g += c[1]; b += c[2];
                }
            }
            const i = (y * width + x) * 4;
            px[i] = Math.round(r / (SS * SS));
            px[i + 1] = Math.round(g / (SS * SS));
            px[i + 2] = Math.round(b / (SS * SS));
            px[i + 3] = 255;
        }
    }
    return px;
}

// ---------- compilar ----------
console.log(`• V+ TV ${version.name} (${version.code}) — build-tools ${path.basename(BT)}, ${path.basename(path.dirname(PLATFORM))}`);

run(exe('aapt2'), ['compile', '--dir', w('res'), '-o', w('res.zip')]);
fs.mkdirSync(w('gen'));
run(exe('aapt2'), ['link', '-o', w('base.apk'), '-I', PLATFORM, '--manifest', w('AndroidManifest.xml'),
    '--min-sdk-version', '21', '--target-sdk-version', '35',
    ...(INSPECT ? ['--debug-mode'] : []),
    '--version-code', String(version.code), '--version-name', version.name,
    '--java', w('gen'), w('res.zip')]);

const javaFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? javaFiles(path.join(dir, e.name)) : e.name.endsWith('.java') ? [path.join(dir, e.name)] : []));
fs.cpSync(path.join(SRC, 'src'), w('src'), { recursive: true });
fs.mkdirSync(w('classes'));
run(jbin('javac'), ['-source', '8', '-target', '8', '-Xlint:-options', '-encoding', 'UTF-8', '-bootclasspath', PLATFORM,
    '-classpath', path.join(BT, 'core-lambda-stubs.jar'), // lambdas no Java 8 do Android
    '-d', w('classes'), ...javaFiles(w('src')), ...javaFiles(w('gen'))]);

const classFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? classFiles(path.join(dir, e.name)) : e.name.endsWith('.class') ? [path.join(dir, e.name)] : []));
fs.mkdirSync(w('dex'));
run(jbin('java'), ['-cp', path.join(BT, 'lib', 'd8.jar'), 'com.android.tools.r8.D8', '--release', '--min-api', '21',
    '--lib', PLATFORM, '--output', w('dex'), ...classFiles(w('classes'))]);

run(exe('aapt'), ['add', w('base.apk'), 'classes.dex'], { cwd: w('dex') });
run(exe('zipalign'), ['-p', '-f', '4', w('base.apk'), w('aligned.apk')]);

// ---------- assinar ----------
fs.mkdirSync(LOCAL, { recursive: true });
let pass;
if (fs.existsSync(KEYSTORE)) {
    pass = (fs.readFileSync(KEYINFO, 'utf8').match(/^senha=(.+)$/m) || [])[1]?.trim();
    if (!pass) fail(`Achei ${KEYSTORE}, mas não a senha em ${KEYINFO} (linha "senha=...").`);
} else {
    pass = crypto.randomBytes(18).toString('base64url');
    run(jbin('keytool'), ['-genkeypair', '-keystore', KEYSTORE, '-storetype', 'PKCS12', '-alias', 'vplus-tv',
        '-keyalg', 'RSA', '-keysize', '3072', '-validity', '10000', '-dname', 'CN=VPlus TV',
        '-storepass', pass, '-keypass', pass]);
    fs.writeFileSync(KEYINFO, `# Chave que assina o V+ TV. Guarde este arquivo e o vplus-tv.keystore em lugar seguro.\n# Sem eles, a TV não aceita atualizar o app.\nalias=vplus-tv\nsenha=${pass}\n`);
    console.log(`• chave nova criada em .local/vplus-tv.keystore (guarde uma cópia!)`);
}
run(jbin('java'), ['-jar', path.join(BT, 'lib', 'apksigner.jar'), 'sign', '--ks', KEYSTORE, '--ks-key-alias', 'vplus-tv',
    '--ks-pass', `pass:${pass}`, '--key-pass', `pass:${pass}`, '--out', w('VPlusTV.apk'), w('aligned.apk')]);
run(jbin('java'), ['-jar', path.join(BT, 'lib', 'apksigner.jar'), 'verify', w('VPlusTV.apk')]);

if (TEST_OUT) {
    fs.mkdirSync(path.dirname(path.resolve(TEST_OUT)), { recursive: true });
    fs.copyFileSync(w('VPlusTV.apk'), TEST_OUT);
    console.log(`✓ APK de teste (abre ${TEST_URL}): ${TEST_OUT}`);
    process.exit(0);
}
for (const out of OUT) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.copyFileSync(w('VPlusTV.apk'), out);
}
fs.writeFileSync(VERSION_FILE, JSON.stringify(version, null, 2) + '\n');
// O site avisa as TVs com APK mais velho que existe versão nova (js/tv.js lê tvVersion).
const INFO = path.join(ROOT, 'public', 'app-info.json');
const info = JSON.parse(fs.readFileSync(INFO, 'utf8'));
if (info.tvVersion !== version.name) {
    info.tvVersion = version.name;
    fs.writeFileSync(INFO, JSON.stringify(info, null, 2) + '\n');
}
const kb = Math.round(fs.statSync(OUT[0]).size / 1024);
console.log(`✓ APK pronto (${kb} KB): dist/VPlusTV.apk e public/app/VPlusTV.apk`);
console.log('  Depois do deploy, na TV: Downloader → digite  vplus-sage.vercel.app/tv');
