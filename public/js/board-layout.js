// Linhas do Início montadas a partir do Cinemeta (o catálogo do Stremio).
// Tudo aqui se atualiza sozinho: populares, lançamentos do ano, gêneros e
// franquias são consultados ao vivo cada vez que o app abre.
//
// Cada linha: { type, catalog, title, extra? }
//   catalog "top"        → populares (aceita genre e search)
//   catalog "year"       → lançamentos; sem extra, usa o ano mais recente que o Cinemeta oferece
//   catalog "imdbRating" → mais bem avaliados (aceita genre)
// title é uma chave de i18n.js; "{year}" no texto vira o ano escolhido.
//
// Para mudar a ordem ou acrescentar linhas, edite esta lista.

export const CINEMETA_ID = 'com.linvo.cinemeta';

/** Quantas linhas do Cinemeta vêm antes das linhas dos outros addons instalados. */
export const LEADING_ROWS = 4;

export const BOARD_LAYOUT = [
    { type: 'movie', catalog: 'top', title: 'row.trendingMovies' },
    { type: 'movie', catalog: 'year', title: 'row.newMovies' },
    { type: 'series', catalog: 'top', title: 'row.trendingSeries' },
    { type: 'series', catalog: 'year', title: 'row.newSeries' },

    { type: 'movie', catalog: 'top', extra: { search: 'spider-man' }, title: 'row.spiderman' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Action' }, title: 'row.action' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Comedy' }, title: 'row.comedy' },
    { type: 'series', catalog: 'top', extra: { genre: 'Comedy' }, title: 'row.comedySeries' },
    { type: 'movie', catalog: 'top', extra: { search: 'avengers' }, title: 'row.avengers' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Horror' }, title: 'row.horror' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Animation' }, title: 'row.animation' },
    { type: 'movie', catalog: 'top', extra: { search: 'harry potter' }, title: 'row.harryPotter' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Sci-Fi' }, title: 'row.scifi' },
    { type: 'series', catalog: 'top', extra: { genre: 'Crime' }, title: 'row.crimeSeries' },
    { type: 'movie', catalog: 'top', extra: { search: 'star wars' }, title: 'row.starWars' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Romance' }, title: 'row.romance' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Thriller' }, title: 'row.thriller' },
    { type: 'movie', catalog: 'top', extra: { search: 'batman' }, title: 'row.batman' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Family' }, title: 'row.family' },
    { type: 'series', catalog: 'top', extra: { genre: 'Reality-TV' }, title: 'row.reality' },
    { type: 'movie', catalog: 'top', extra: { search: 'fast & furious' }, title: 'row.fastFurious' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Drama' }, title: 'row.drama' },
    { type: 'series', catalog: 'top', extra: { genre: 'Drama' }, title: 'row.dramaSeries' },
    { type: 'movie', catalog: 'top', extra: { search: 'jurassic' }, title: 'row.jurassic' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Fantasy' }, title: 'row.fantasy' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Documentary' }, title: 'row.documentary' },
    { type: 'movie', catalog: 'top', extra: { search: 'toy story' }, title: 'row.toyStory' },
    { type: 'movie', catalog: 'top', extra: { genre: 'Crime' }, title: 'row.crime' },
    { type: 'series', catalog: 'top', extra: { genre: 'Animation' }, title: 'row.animatedSeries' },
    { type: 'movie', catalog: 'top', extra: { search: 'john wick' }, title: 'row.johnWick' },
    { type: 'series', catalog: 'top', extra: { genre: 'Sci-Fi' }, title: 'row.scifiSeries' },

    { type: 'movie', catalog: 'imdbRating', title: 'row.topMovies' },
    { type: 'series', catalog: 'imdbRating', title: 'row.topSeries' }
];

/** Gêneros do botão "Gêneros" e das fileiras das abas Séries e Filmes, nesta ordem (nomes em i18n.js: "genre.X"). */
export const GENRES = [
    'Action', 'Comedy', 'Thriller', 'Horror', 'Drama', 'Romance', 'Sci-Fi', 'Fantasy', 'Adventure', 'Animation', 'Crime',
    'Mystery', 'Family', 'Documentary', 'Reality-TV', 'War', 'History', 'Biography', 'Western', 'Sport', 'Talk-Show', 'Game-Show'
];

/** Abas Séries e Filmes: destaques e, depois, uma fileira por gênero. Gênero que o Cinemeta não oferece some sozinho. */
export const browseLayout = (type) => [
    { type, catalog: 'top', title: type === 'movie' ? 'row.trendingMovies' : 'row.trendingSeries' },
    { type, catalog: 'year', title: type === 'movie' ? 'row.newMovies' : 'row.newSeries' },
    { type, catalog: 'imdbRating', title: type === 'movie' ? 'row.topMovies' : 'row.topSeries' },
    ...GENRES.map((genre) => ({ type, catalog: 'top', extra: { genre }, title: `genre.${genre}` }))
];
