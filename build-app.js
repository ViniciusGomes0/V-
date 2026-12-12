// Gera dist/VPlus.exe: um único executável Windows com o Node, o server.js e
// todos os arquivos de public/ embutidos (Node Single Executable Applications).
//
// Uso: node prototipo/build-app.js
// Requer: Node 20+ no Windows e acesso ao npm (usa o "postject" do projeto Node.js).

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = __dirname;
const DIST = path.join(ROOT, 'dist');
const BUILD = path.join(ROOT, 'build');
const OUT_EXE = path.join(DIST, 'VPlus.exe');
const BLOB = path.join(BUILD, 'sea-prep.blob');
const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
const ICON = path.join(ROOT, 'assets', 'vplus.ico');
const APP_VERSION = (fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8').match(/APP_VERSION = '([^']+)'/) || [])[1] || '1.0.0';

if (process.platform !== 'win32') {
    console.error('Este build gera um .exe e precisa rodar no Windows.');
    process.exit(1);
}

function walk(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const full = path.join(dir, e.name);
        return e.isDirectory() ? walk(full) : [full];
    });
}

fs.rmSync(BUILD, { recursive: true, force: true });
fs.mkdirSync(BUILD, { recursive: true });
fs.mkdirSync(DIST, { recursive: true });

// 0) Ícone (assets/vplus.ico + public/icon-*.png) e addon estático (public/addon/).
execFileSync(process.execPath, [path.join(ROOT, 'tools', 'make-icon.js')], { stdio: 'inherit' });
execFileSync(process.execPath, [path.join(ROOT, 'tools', 'build-addon.js')], { stdio: 'inherit' });

// 1) Configuração do SEA: server.js como entrada + public/ como assets.
const assets = {};
for (const file of walk(path.join(ROOT, 'public'))) {
    const key = path.relative(ROOT, file).split(path.sep).join('/'); // ex.: public/js/app.js
    assets[key] = file;
}
// Lista dos arquivos do site embutido: o atualizador compara com o GitHub para saber o que mudou.
const fileList = Object.keys(assets).map((k) => k.slice('public/'.length));
const fileListPath = path.join(BUILD, 'public-files.json');
fs.writeFileSync(fileListPath, JSON.stringify(fileList));
assets['public-files.json'] = fileListPath;
const config = {
    main: path.join(ROOT, 'server.js'),
    output: BLOB,
    disableExperimentalSEAWarning: true,
    useCodeCache: false,
    assets
};
const configPath = path.join(BUILD, 'sea-config.json');
fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
console.log(`• ${Object.keys(assets).length} arquivos de public/ embutidos`);

// 2) Gera o blob de preparação.
execFileSync(process.execPath, ['--experimental-sea-config', configPath], { stdio: 'inherit' });

// 3) Copia o node.exe e troca ícone e informações de versão (rcedit, do projeto Electron).
//    Precisa vir ANTES do postject: reescrever os recursos depois apagaria o blob injetado.
fs.rmSync(OUT_EXE, { force: true });
fs.copyFileSync(process.execPath, OUT_EXE);
const TOOLS = path.join(BUILD, 'tools'); // rcedit
execFileSync('npm.cmd', ['install', '--no-save', '--no-audit', '--no-fund', '--loglevel=error', '--prefix', `"${TOOLS}"`, 'rcedit@5.0.2'], { stdio: 'inherit', shell: true });
const rcedit = path.join(TOOLS, 'node_modules', 'rcedit', 'bin', 'rcedit-x64.exe');
// Mesmo binário do release oficial github.com/electron/rcedit v2.0.0 (conferido por hash).
const RCEDIT_SHA256 = '3e7801db1a5edbec91b49a24a094aad776cb4515488ea5a4ca2289c400eade2a';
const rceditHash = require('crypto').createHash('sha256').update(fs.readFileSync(rcedit)).digest('hex');
if (rceditHash !== RCEDIT_SHA256) throw new Error(`rcedit-x64.exe com hash inesperado (${rceditHash}); build abortado.`);
execFileSync(rcedit, [
    OUT_EXE,
    '--set-icon', ICON,
    '--set-version-string', 'ProductName', 'V+',
    '--set-version-string', 'FileDescription', 'V+',
    '--set-version-string', 'CompanyName', 'V+',
    '--set-version-string', 'OriginalFilename', 'VPlus.exe',
    '--set-version-string', 'InternalName', 'VPlus',
    '--set-version-string', 'LegalCopyright', '',
    '--set-file-version', APP_VERSION,
    '--set-product-version', APP_VERSION
], { stdio: 'inherit' });
console.log('• ícone e versão aplicados');
// shell: true é necessário para o npx.cmd; os caminhos vão entre aspas (têm espaço e acento).
const q = (s) => `"${s}"`;
execFileSync('npx.cmd', ['--yes', 'postject@1.0.0-alpha.6', q(OUT_EXE), 'NODE_SEA_BLOB', q(BLOB), '--sentinel-fuse', SEA_FUSE], {
    stdio: 'inherit',
    shell: true
});

// 4) Troca o subsistema do PE de "console" para "GUI": o app abre sem janela preta de terminal.
const exe = fs.readFileSync(OUT_EXE);
const peOffset = exe.readUInt32LE(0x3c);
if (exe.toString('latin1', peOffset, peOffset + 4) !== 'PE\0\0') throw new Error('Cabeçalho PE não encontrado');
const subsystemOffset = peOffset + 4 + 20 + 68; // assinatura + COFF header + campo Subsystem do optional header
exe.writeUInt16LE(2, subsystemOffset); // 2 = IMAGE_SUBSYSTEM_WINDOWS_GUI
fs.writeFileSync(OUT_EXE, exe);

fs.rmSync(BUILD, { recursive: true, force: true });
const mb = (fs.statSync(OUT_EXE).size / 1024 / 1024).toFixed(1);
console.log(`✔ ${path.relative(process.cwd(), OUT_EXE)} (${mb} MB)`);
