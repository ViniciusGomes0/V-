// Linhas do Início montadas a partir do Cinemeta (o catálogo do Stremio).
// Tudo aqui se atualiza sozinho: populares, lançamentos do ano, gêneros e
// franquias são consultados ao vivo cada vez que o app abre.
//
// Cada linha: { type, catalog, title, extra? }
//   catalog "top"        → populares (aceita genre e search)
//   catalog "year"       → lançamentos; sem extra, usa o ano mais recente que o Cinemeta oferece
//   catalog "imdbRating" → mais bem avaliados (aceita genre)
// "{year}" no título vira o ano escolhido.
//
// Para mudar a ordem ou acrescentar linhas, edite esta lista.

export const CINEMETA_ID = 'com.linvo.cinemeta';

/** Quantas linhas do Cinemeta vêm antes das linhas dos outros addons instalados. */
export const LEADING_ROWS = 4;

export const BOARD_LAYOUT = [
    { type: 'movie', catalog: 'top', title: 'Filmes em alta' },
    { type: 'movie', catalog: 'year', title: 'Lançamentos de filmes {year}' },
    { type: 'series', catalog: 'top', title: 'Séries em alta' },
    { type: 'series', catalog: 'year', title: 'Lançamentos de séries {year}' },

    { type: 'movie', catalog: 'top', extra: { search: 'spider-man' }, title: 'Homem-Aranha' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Action' }, title: 'Ação' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Comedy' }, title: 'Comédia' },
    { type: 'series', catalog: 'top', extra: { genre: 'Comedy' }, title: 'Séries de comédia' },
    { type: 'movie', catalog: 'top', extra: { search: 'avengers' }, title: 'Vingadores' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Horror' }, title: 'Terror' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Animation' }, title: 'Animação' },
    { type: 'movie', catalog: 'top', extra: { search: 'harry potter' }, title: 'Harry Potter' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Sci-Fi' }, title: 'Ficção científica' },
    { type: 'series', catalog: 'top', extra: { genre: 'Crime' }, title: 'Séries policiais' },
    { type: 'movie', catalog: 'top', extra: { search: 'star wars' }, title: 'Star Wars' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Romance' }, title: 'Romance' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Thriller' }, title: 'Suspense' },
    { type: 'movie', catalog: 'top', extra: { search: 'batman' }, title: 'Batman' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Family' }, title: 'Para a família' },
    { type: 'series', catalog: 'top', extra: { genre: 'Reality-TV' }, title: 'Reality shows' },
    { type: 'movie', catalog: 'top', extra: { search: 'fast & furious' }, title: 'Velozes e Furiosos' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Drama' }, title: 'Drama' },
    { type: 'series', catalog: 'top', extra: { genre: 'Drama' }, title: 'Séries de drama' },
    { type: 'movie', catalog: 'top', extra: { search: 'jurassic' }, title: 'Jurassic Park' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Fantasy' }, title: 'Fantasia' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Documentary' }, title: 'Documentários' },
    { type: 'movie', catalog: 'top', extra: { search: 'toy story' }, title: 'Toy Story' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Crime' }, title: 'Crime' },
    { type: 'series', catalog: 'top', extra: { genre: 'Animation' }, title: 'Séries de animação' },
    { type: 'movie', catalog: 'top', extra: { search: 'john wick' }, title: 'John Wick' },
    { type: 'series', catalog: 'top', extra: { genre: 'Sci-Fi' }, title: 'Séries de ficção científica' },

    { type: 'movie', catalog: 'imdbRating', title: 'Filmes mais bem avaliados' },
    { type: 'series', catalog: 'imdbRating', title: 'Séries mais bem avaliadas' }
];
