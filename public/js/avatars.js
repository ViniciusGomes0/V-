// Personagens para a foto do perfil: desenhos próprios em SVG (nada baixado de fora, funciona
// sem internet e na TV). Cada um é desenhado num quadrado 100×100, por cima da cor do perfil.
// O número guardado no banco (coluna "icon") é a posição na lista + 1; 0 = só a inicial do nome.
// Para adicionar personagens, acrescente NO FIM da lista (mudar a ordem troca o boneco de quem já escolheu).

const D = '#1d1633';      // traço escuro (olhos, boca)
const PINK = '#ff9fc4';   // bochechas
const blush = (x1, x2, y, o = 0.55) =>
    `<circle cx="${x1}" cy="${y}" r="3.6" fill="${PINK}" opacity="${o}"/><circle cx="${x2}" cy="${y}" r="3.6" fill="${PINK}" opacity="${o}"/>`;
const shoulders = (fill, top = 76, w = 28) =>
    `<path d="M${50 - w} 100C${50 - w} ${top + 8} ${50 - w + 12} ${top} 50 ${top}S${50 + w} ${top + 8} ${50 + w} 100Z" fill="${fill}"/>`;

export const AVATAR_ICONS = [
    {
        id: 'robo', name: { 'pt-BR': 'Robô', en: 'Robot', es: 'Robot' },
        svg: `${shoulders('#cfd6e3', 78)}
            <circle cx="50" cy="90" r="4" fill="#ff5c7a"/>
            <path d="M50 30V17" stroke="#c3cad8" stroke-width="4" stroke-linecap="round"/>
            <circle cx="50" cy="14" r="5.5" fill="#ff5c7a"/><circle cx="48.3" cy="12.4" r="1.6" fill="#fff" opacity=".7"/>
            <rect x="13" y="43" width="11" height="18" rx="4" fill="#b3bccd"/><rect x="76" y="43" width="11" height="18" rx="4" fill="#b3bccd"/>
            <rect x="21" y="27" width="58" height="47" rx="15" fill="#eef1f7"/>
            <rect x="21" y="27" width="58" height="10" rx="5" fill="#fff" opacity=".55"/>
            <rect x="29" y="37" width="42" height="26" rx="10" fill="${D}"/>
            <circle cx="40.5" cy="48.5" r="5" fill="#5ef0ff"/><circle cx="59.5" cy="48.5" r="5" fill="#5ef0ff"/>
            <circle cx="39" cy="47" r="1.6" fill="#fff"/><circle cx="58" cy="47" r="1.6" fill="#fff"/>
            <rect x="44" y="56" width="12" height="2.6" rx="1.3" fill="#5ef0ff"/>`
    },
    {
        id: 'gato', name: { 'pt-BR': 'Gato', en: 'Cat', es: 'Gato' },
        svg: `${shoulders('#3a3352')}
            <ellipse cx="50" cy="93" rx="10" ry="11" fill="#fff" opacity=".18"/>
            <path d="M24 42 29 12 47 29Z" fill="#3a3352"/><path d="M29.5 34 31.5 20 41 29.5Z" fill="${PINK}"/>
            <path d="M76 42 71 12 53 29Z" fill="#3a3352"/><path d="M70.5 34 68.5 20 59 29.5Z" fill="${PINK}"/>
            <ellipse cx="50" cy="51" rx="29" ry="25" fill="#3a3352"/>
            <ellipse cx="40" cy="48" rx="5.6" ry="6.6" fill="#ffd43b"/><ellipse cx="60" cy="48" rx="5.6" ry="6.6" fill="#ffd43b"/>
            <ellipse cx="40" cy="48" rx="2" ry="5.4" fill="${D}"/><ellipse cx="60" cy="48" rx="2" ry="5.4" fill="${D}"/>
            <circle cx="38.4" cy="45.6" r="1.3" fill="#fff"/><circle cx="58.4" cy="45.6" r="1.3" fill="#fff"/>
            <path d="M46.6 57h6.8L50 61Z" fill="${PINK}"/>
            <path d="M50 61q-3.5 4.5-7.5 1.5M50 61q3.5 4.5 7.5 1.5" stroke="#fff" stroke-opacity=".75" stroke-width="1.6" fill="none" stroke-linecap="round"/>
            <path d="M31 57 15 54M31 61 15 63M69 57l16-3M69 61l16 2" stroke="#fff" stroke-opacity=".45" stroke-width="1.3" stroke-linecap="round"/>`
    },
    {
        id: 'raposa', name: { 'pt-BR': 'Raposa', en: 'Fox', es: 'Zorro' },
        svg: `${shoulders('#e8702a')}
            <path d="M40 100C40 88 44 80 50 80S60 88 60 100Z" fill="#fff4ea"/>
            <path d="M23 42 27 11 47 28Z" fill="#f07a2a"/><path d="M28.5 33 30 19 40 28Z" fill="#3b1f12"/>
            <path d="M77 42 73 11 53 28Z" fill="#f07a2a"/><path d="M71.5 33 70 19 60 28Z" fill="#3b1f12"/>
            <path d="M50 76 21 46C21 32 34 23 50 23S79 32 79 46Z" fill="#f07a2a"/>
            <path d="M50 76 21 46C30 50 41 52 50 61 59 52 70 50 79 46Z" fill="#fff4ea"/>
            <ellipse cx="38" cy="44" rx="3.6" ry="4.6" fill="${D}"/><ellipse cx="62" cy="44" rx="3.6" ry="4.6" fill="${D}"/>
            <circle cx="36.8" cy="42.5" r="1.2" fill="#fff"/><circle cx="60.8" cy="42.5" r="1.2" fill="#fff"/>
            <ellipse cx="50" cy="71" rx="4.4" ry="3.2" fill="${D}"/>`
    },
    {
        id: 'panda', name: { 'pt-BR': 'Panda', en: 'Panda', es: 'Panda' },
        svg: `${shoulders('#2a2440')}
            <circle cx="27" cy="28" r="10.5" fill="#2a2440"/><circle cx="73" cy="28" r="10.5" fill="#2a2440"/>
            <ellipse cx="50" cy="50" rx="29.5" ry="26.5" fill="#fbfbfd"/>
            <ellipse cx="38" cy="49" rx="7" ry="9.5" transform="rotate(-28 38 49)" fill="#2a2440"/>
            <ellipse cx="62" cy="49" rx="7" ry="9.5" transform="rotate(28 62 49)" fill="#2a2440"/>
            <circle cx="39" cy="48" r="2.8" fill="#fff"/><circle cx="61" cy="48" r="2.8" fill="#fff"/>
            <ellipse cx="50" cy="60" rx="4.6" ry="3.2" fill="#2a2440"/>
            <path d="M46 64.5q4 4 8 0" stroke="#2a2440" stroke-width="2" fill="none" stroke-linecap="round"/>
            ${blush(31, 69, 63)}`
    },
    {
        id: 'astronauta', name: { 'pt-BR': 'Astronauta', en: 'Astronaut', es: 'Astronauta' },
        svg: `${shoulders('#eef1f7', 74, 30)}
            <rect x="41" y="85" width="18" height="11" rx="2.5" fill="#c3cad8"/>
            <circle cx="45.5" cy="90.5" r="2" fill="#ff5c7a"/><circle cx="52" cy="90.5" r="2" fill="#2fb7f5"/>
            <rect x="15" y="39" width="7" height="16" rx="3.5" fill="#c3cad8"/><rect x="78" y="39" width="7" height="16" rx="3.5" fill="#c3cad8"/>
            <circle cx="50" cy="46" r="29" fill="#f4f6fb"/>
            <path d="M24 38a29 29 0 0 1 52 0" stroke="#fff" stroke-width="3" fill="none" opacity=".8"/>
            <rect x="29" y="31" width="42" height="31" rx="15.5" fill="${D}"/>
            <circle cx="58" cy="40" r="1.1" fill="#fff" opacity=".8"/><circle cx="64" cy="51" r=".9" fill="#fff" opacity=".7"/>
            <circle cx="42" cy="55" r=".9" fill="#fff" opacity=".6"/><circle cx="50" cy="37" r=".7" fill="#fff" opacity=".6"/>
            <path d="M35 44q2-7 10-8" stroke="#fff" stroke-opacity=".6" stroke-width="3" fill="none" stroke-linecap="round"/>`
    },
    {
        id: 'alien', name: { 'pt-BR': 'Alien', en: 'Alien', es: 'Alien' },
        svg: `${shoulders('#55c044', 78, 26)}
            <path d="M41 26 32 11M59 26l9-15" stroke="#7ee36b" stroke-width="3.2" stroke-linecap="round"/>
            <circle cx="32" cy="10" r="4.6" fill="#c3ff9e"/><circle cx="68" cy="10" r="4.6" fill="#c3ff9e"/>
            <path d="M50 20c20 0 30 14 30 26 0 16-16 31-30 31S20 62 20 46c0-12 10-26 30-26Z" fill="#7ee36b"/>
            <ellipse cx="37.5" cy="49" rx="9.5" ry="6.2" transform="rotate(25 37.5 49)" fill="${D}"/>
            <ellipse cx="62.5" cy="49" rx="9.5" ry="6.2" transform="rotate(-25 62.5 49)" fill="${D}"/>
            <circle cx="35" cy="46.5" r="2.2" fill="#fff"/><circle cx="60" cy="46.5" r="2.2" fill="#fff"/>
            <path d="M45 65q5 3.5 10 0" stroke="${D}" stroke-width="2.2" fill="none" stroke-linecap="round"/>`
    },
    {
        id: 'fantasma', name: { 'pt-BR': 'Fantasma', en: 'Ghost', es: 'Fantasma' },
        svg: `<path d="M23 93V46c0-16 12-27 27-27s27 11 27 27v47q-4.5-8-9 0t-9 0q-4.5-8-9 0t-9 0q-4.5-8-9 0t-9 0Z" fill="#fbfbff"/>
            <path d="M14 66q4-10 10-8M86 66q-4-10-10-8" stroke="#fbfbff" stroke-width="7" fill="none" stroke-linecap="round"/>
            <ellipse cx="41" cy="47" rx="4.6" ry="6.2" fill="${D}"/><ellipse cx="59" cy="47" rx="4.6" ry="6.2" fill="${D}"/>
            <circle cx="39.6" cy="44.6" r="1.5" fill="#fff"/><circle cx="57.6" cy="44.6" r="1.5" fill="#fff"/>
            <ellipse cx="50" cy="62" rx="4" ry="5" fill="${D}"/>
            ${blush(34, 66, 57)}`
    },
    {
        id: 'pipoca', name: { 'pt-BR': 'Pipoca', en: 'Popcorn', es: 'Palomitas' },
        svg: `<g fill="#fff6d8">
                <circle cx="31" cy="36" r="10"/><circle cx="43" cy="27" r="11"/><circle cx="57" cy="27" r="11"/>
                <circle cx="69" cy="36" r="10"/><circle cx="38" cy="40" r="9"/><circle cx="62" cy="40" r="9"/><circle cx="50" cy="35" r="10"/>
            </g>
            <g fill="#ffd56b"><circle cx="45" cy="30" r="3"/><circle cx="61" cy="31" r="2.6"/><circle cx="33" cy="38" r="2.4"/><circle cx="52" cy="38" r="2.2"/><circle cx="68" cy="39" r="2.2"/></g>
            <path d="M25 44h50l-7.5 54h-35Z" fill="#fff"/>
            <path d="M25 44h8.3l3.9 54h-4.7ZM41.7 44h8.3v54h-4.7ZM58.3 44h8.4l-4.6 54h-4.7Z" fill="#e5484d"/>
            <rect x="23" y="41" width="54" height="7" rx="3.5" fill="#fff"/>
            <rect x="38" y="58" width="24" height="22" rx="8" fill="#fff"/>
            <circle cx="44.5" cy="66" r="2.6" fill="${D}"/><circle cx="55.5" cy="66" r="2.6" fill="${D}"/>
            <path d="M46 72q4 4 8 0" stroke="${D}" stroke-width="2.2" fill="none" stroke-linecap="round"/>`
    },
    {
        id: 'dino', name: { 'pt-BR': 'Dino', en: 'Dino', es: 'Dino' },
        svg: `${shoulders('#2fae78')}
            <ellipse cx="50" cy="96" rx="13" ry="13" fill="#a8f0c6" opacity=".55"/>
            <path d="M36 30 40 15 48 26ZM45 25l6-15 6 15ZM53 26l8-11 4 15Z" fill="#ffd43b"/>
            <ellipse cx="50" cy="50" rx="29" ry="25" fill="#46d68d"/>
            <circle cx="39" cy="44" r="7.5" fill="#fff"/><circle cx="61" cy="44" r="7.5" fill="#fff"/>
            <circle cx="40" cy="45" r="3.8" fill="${D}"/><circle cx="60" cy="45" r="3.8" fill="${D}"/>
            <circle cx="41.2" cy="43.6" r="1.2" fill="#fff"/><circle cx="61.2" cy="43.6" r="1.2" fill="#fff"/>
            <circle cx="46" cy="56" r="1.4" fill="#1f7a52"/><circle cx="54" cy="56" r="1.4" fill="#1f7a52"/>
            <path d="M35 61q15 13 30 0" stroke="${D}" stroke-width="2.4" fill="none" stroke-linecap="round"/>
            <path d="M40 64.4 42 68l2.3-2.4M56 65.6l2 2.4 2-3.6" fill="#fff"/>`
    },
    {
        id: 'coruja', name: { 'pt-BR': 'Coruja', en: 'Owl', es: 'Búho' },
        svg: `${shoulders('#8b5e3c', 72)}
            <path d="M38 100q0-14 12-16 12 2 12 16Z" fill="#e8cfa8"/>
            <path d="M44 90q3 2 6 0 3 2 6 0M43 96q3.5 2 7 0 3.5 2 7 0" stroke="#b78a5e" stroke-width="1.4" fill="none"/>
            <path d="M22 52c0-16 4-28 8-34l10 10q10-3 20 0l10-10c4 6 8 18 8 34 0 16-12 26-28 26S22 68 22 52Z" fill="#a0714b"/>
            <circle cx="38" cy="48" r="11.5" fill="#f6e7cf"/><circle cx="62" cy="48" r="11.5" fill="#f6e7cf"/>
            <circle cx="38" cy="48" r="6" fill="#f59e0b"/><circle cx="62" cy="48" r="6" fill="#f59e0b"/>
            <circle cx="38" cy="48" r="3.2" fill="${D}"/><circle cx="62" cy="48" r="3.2" fill="${D}"/>
            <circle cx="36.8" cy="46.6" r="1.2" fill="#fff"/><circle cx="60.8" cy="46.6" r="1.2" fill="#fff"/>
            <path d="M45.5 58h9L50 66.5Z" fill="#f59e0b"/>`
    },
    {
        id: 'ninja', name: { 'pt-BR': 'Ninja', en: 'Ninja', es: 'Ninja' },
        svg: `${shoulders('#26213a', 74)}
            <path d="M42 74 50 88l8-14" stroke="#3a3352" stroke-width="3" fill="none"/>
            <circle cx="50" cy="47" r="27.5" fill="#26213a"/>
            <path d="M76 34 91 27 87 38ZM76 37l12 8-8 2Z" fill="#e5484d"/>
            <rect x="23" y="29" width="54" height="7" rx="2" fill="#e5484d"/>
            <rect x="27.5" y="39" width="45" height="16" rx="8" fill="#f2c9a0"/>
            <ellipse cx="40" cy="48" rx="4" ry="3.4" fill="${D}"/><ellipse cx="60" cy="48" rx="4" ry="3.4" fill="${D}"/>
            <circle cx="41" cy="47" r="1.1" fill="#fff"/><circle cx="61" cy="47" r="1.1" fill="#fff"/>
            <path d="M34 42.4l10 2.2M66 42.4l-10 2.2" stroke="${D}" stroke-width="2.4" stroke-linecap="round"/>`
    },
    {
        id: 'urso', name: { 'pt-BR': 'Urso', en: 'Bear', es: 'Oso' },
        svg: `${shoulders('#8f6140')}
            <circle cx="27" cy="29" r="10.5" fill="#a87650"/><circle cx="73" cy="29" r="10.5" fill="#a87650"/>
            <circle cx="27" cy="29" r="5.5" fill="#dcae80"/><circle cx="73" cy="29" r="5.5" fill="#dcae80"/>
            <ellipse cx="50" cy="51" rx="28.5" ry="26" fill="#b07b50"/>
            <ellipse cx="50" cy="61" rx="11.5" ry="9" fill="#ecc79e"/>
            <ellipse cx="50" cy="57" rx="4.8" ry="3.4" fill="#2b1a10"/>
            <path d="M50 60v3.5M46 63.5q4 4 8 0" stroke="#2b1a10" stroke-width="2" fill="none" stroke-linecap="round"/>
            <circle cx="39" cy="47" r="3.3" fill="#2b1a10"/><circle cx="61" cy="47" r="3.3" fill="#2b1a10"/>
            <circle cx="38" cy="46" r="1" fill="#fff"/><circle cx="60" cy="46" r="1" fill="#fff"/>
            ${blush(31, 69, 59, 0.4)}`
    },
    {
        id: 'pinguim', name: { 'pt-BR': 'Pinguim', en: 'Penguin', es: 'Pingüino' },
        svg: `${shoulders('#26213a', 72)}
            <path d="M36 100c0-12 6-20 14-20s14 8 14 20Z" fill="#fff"/>
            <ellipse cx="50" cy="47" rx="26.5" ry="25.5" fill="#26213a"/>
            <path d="M50 40c-6-10-22-6-20 10 1 12 10 20 20 20s19-8 20-20c2-16-14-20-20-10Z" fill="#fff"/>
            <circle cx="41" cy="48" r="3.5" fill="${D}"/><circle cx="59" cy="48" r="3.5" fill="${D}"/>
            <circle cx="40" cy="47" r="1.1" fill="#fff"/><circle cx="58" cy="47" r="1.1" fill="#fff"/>
            <path d="M44 55.5h12L50 62.5Z" fill="#f59e0b"/>
            ${blush(35, 65, 58, 0.5)}`
    },
    {
        id: 'sapo', name: { 'pt-BR': 'Sapo', en: 'Frog', es: 'Rana' },
        svg: `${shoulders('#4fa52f', 76, 30)}
            <ellipse cx="50" cy="97" rx="14" ry="12" fill="#d9f5b0" opacity=".8"/>
            <circle cx="33" cy="31" r="11.5" fill="#6cc644"/><circle cx="67" cy="31" r="11.5" fill="#6cc644"/>
            <ellipse cx="50" cy="53" rx="31" ry="22" fill="#6cc644"/>
            <circle cx="33" cy="31" r="7.6" fill="#fff"/><circle cx="67" cy="31" r="7.6" fill="#fff"/>
            <circle cx="34" cy="32" r="4" fill="${D}"/><circle cx="66" cy="32" r="4" fill="${D}"/>
            <circle cx="35.2" cy="30.6" r="1.3" fill="#fff"/><circle cx="67.2" cy="30.6" r="1.3" fill="#fff"/>
            <circle cx="46" cy="47" r="1.3" fill="#2e6b1a"/><circle cx="54" cy="47" r="1.3" fill="#2e6b1a"/>
            <path d="M33 56q17 14 34 0" stroke="${D}" stroke-width="2.4" fill="none" stroke-linecap="round"/>
            ${blush(28, 72, 58, 0.5)}`
    },
    {
        id: 'monstro', name: { 'pt-BR': 'Monstrinho', en: 'Monster', es: 'Monstruo' },
        svg: `<path d="M33 31q-8-12-1-21 1 11 8 16ZM67 31q8-12 1-21-1 11-8 16Z" fill="#fff6d8"/>
            <path d="M21 100V50c0-17 13-28 29-28s29 11 29 28v50Z" fill="#ff7ab8"/>
            <circle cx="30" cy="80" r="3.5" fill="#e04f95"/><circle cx="70" cy="74" r="4.5" fill="#e04f95"/><circle cx="64" cy="92" r="2.8" fill="#e04f95"/>
            <circle cx="33" cy="34" r="2.5" fill="#ffb3d6"/><circle cx="68" cy="40" r="2" fill="#ffb3d6"/>
            <circle cx="50" cy="46" r="13.5" fill="#fff"/>
            <circle cx="50" cy="47" r="7.5" fill="#2fb7f5"/><circle cx="50" cy="47" r="3.8" fill="${D}"/>
            <circle cx="47.4" cy="44.4" r="2" fill="#fff"/>
            <path d="M37 66q13 15 26 0Z" fill="${D}"/>
            <path d="M42 66.6h5l-2.5 4ZM53 66.6h5l-2.5 4Z" fill="#fff"/>`
    },
    {
        id: 'claquete', name: { 'pt-BR': 'Claquete', en: 'Clapperboard', es: 'Claqueta' },
        svg: `<g transform="rotate(-16 22 42)">
                <rect x="20" y="31" width="60" height="11" rx="2.5" fill="#26213a"/>
                <path d="M27 31h8l-6 11h-8ZM43 31h8l-6 11h-8ZM59 31h8l-6 11h-8ZM75 31h5v3l-4.5 8H69Z" fill="#fff"/>
            </g>
            <circle cx="22" cy="43" r="3" fill="#8b84a3"/>
            <rect x="20" y="44" width="60" height="45" rx="5" fill="#26213a"/>
            <rect x="20" y="44" width="60" height="10" fill="#fff"/>
            <path d="M27 44h8l-6 10h-8ZM43 44h8l-6 10h-8ZM59 44h8l-6 10h-8ZM75 44h5v4l-3.5 6H69Z" fill="#26213a"/>
            <circle cx="41" cy="68" r="4" fill="#fff"/><circle cx="59" cy="68" r="4" fill="#fff"/>
            <circle cx="41.8" cy="68.6" r="2" fill="${D}"/><circle cx="59.8" cy="68.6" r="2" fill="${D}"/>
            <path d="M44 77q6 5 12 0" stroke="#fff" stroke-width="2.4" fill="none" stroke-linecap="round"/>`
    }
];

// Desenho do personagem n (1, 2, …) ou '' se for "só a inicial" / número desconhecido.
export function avatarIconSvg(n) {
    const icon = AVATAR_ICONS[(Number(n) || 0) - 1];
    return icon ? `<svg class="avatar-art" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" focusable="false" aria-hidden="true">${icon.svg}</svg>` : '';
}
