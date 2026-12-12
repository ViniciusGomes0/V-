// Utilidades de UI. Tudo que vem de addons é tratado como dado não confiável.

export function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** Só deixa passar URLs http(s); qualquer outra coisa vira string vazia. */
export function safeUrl(value) {
    try {
        const u = new URL(String(value));
        return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : '';
    } catch {
        return '';
    }
}

export function encodePayload(obj) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    let bin = '';
    bytes.forEach((b) => (bin += String.fromCharCode(b)));
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodePayload(str) {
    const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '==='.slice((b64.length + 3) % 4));
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
}

export function formatTime(seconds) {
    if (!isFinite(seconds) || seconds < 0) return '0:00';
    const s = Math.floor(seconds % 60).toString().padStart(2, '0');
    const m = Math.floor((seconds / 60) % 60);
    const h = Math.floor(seconds / 3600);
    return h ? `${h}:${m.toString().padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/**
 * Atualiza uma lista de filhos por chave, recriando só os itens cujo objeto mudou.
 * Mantém a rolagem horizontal das linhas de catálogo enquanto outras carregam.
 */
export function patchList(container, items, keyOf, render) {
    const existing = new Map([...container.children].map((el) => [el.dataset.key, el]));
    let prev = null;
    items.forEach((item) => {
        const key = keyOf(item);
        let el = existing.get(key);
        if (!el || el._item !== item) {
            const tpl = document.createElement('template');
            tpl.innerHTML = render(item).trim();
            const fresh = tpl.content.firstElementChild;
            fresh.dataset.key = key;
            fresh._item = item;
            if (el) {
                const scroller = el.querySelector('.row-scroll');
                const left = scroller ? scroller.scrollLeft : 0;
                el.replaceWith(fresh);
                const newScroller = fresh.querySelector('.row-scroll');
                if (newScroller) newScroller.scrollLeft = left;
            }
            el = fresh;
        }
        existing.delete(key);
        const anchor = prev ? prev.nextSibling : container.firstChild;
        if (el !== anchor) container.insertBefore(el, anchor);
        prev = el;
    });
    existing.forEach((el) => el.remove());
}
