// Watch page. Reads the title data from the query string, builds the
// WatchPlay URL, and exposes season/episode controls for series and anime.

'use strict';

const params = new URLSearchParams(window.location.search);
const WATCHPLAY_ORIGIN = 'https://v2.watchplay.shop';
const SOURCE_PREFS_KEY = 'cinestream:source';
const AUDIO_PREFS_KEY = 'cinestream:audio';
const EPISODE_INDEX_URL = 'data/episodes.json';
const OVERVIEW_SHARDS = 16;
// Seasons known to answer with at least one server on the default source.
// Built incrementally; a title missing from the map is simply "unknown" and
// keeps the plain season 1 default.
const AVAILABILITY_URL = 'data/availability.json';
// Positive list of titles WatchPlay carries. An id absent from it answers 404
// inside the frame, so the player routes to another source instead.
const WATCHPLAY_INDEX_URL = 'data/watchplay.json';

// Ordered by overall coverage. Every source is an independent catalog, so a
// title missing from one usually plays on another; the buttons below the
// heading switch between them without leaving the episode.
const SOURCES = [
  {
    id: 'vidsrc',
    label: 'VidSrc',
    url: (cfg) => cfg.type === 'movie'
      ? 'https://vidsrc.buzz/embed/movie/' + encodeURIComponent(cfg.tmdb || cfg.imdb)
      : 'https://vidsrc.buzz/embed/tv/' + encodeURIComponent(cfg.tmdb)
        + '/' + cfg.season + '/' + cfg.episode
  },
  {
    id: 'watchplay',
    label: 'WatchPlay',
    url: (cfg) => cfg.type === 'movie'
      ? WATCHPLAY_ORIGIN + '/movie/' + encodeURIComponent(cfg.tmdb || cfg.imdb)
      : WATCHPLAY_ORIGIN + '/tvshow/' + encodeURIComponent(cfg.tmdb)
        + '/' + cfg.season + '/' + cfg.episode
  },
  {
    id: 'vidlink',
    label: 'VidLink',
    url: (cfg) => cfg.type === 'movie'
      ? 'https://vidlink.pro/movie/' + encodeURIComponent(cfg.tmdb || cfg.imdb)
      : 'https://vidlink.pro/tv/' + encodeURIComponent(cfg.tmdb)
        + '/' + cfg.season + '/' + cfg.episode
  }
];

const el = {};
let config = null;
let loadTimer = 0;
let lastRecentKey = '';
let episodeIndex = null;
let availability = null;
let watchplay = null;
let sourceFallbackNote = '';
let seasonNotice = '';
let sourceIndex = 0;
let audioMode = 'original';
let overviewRequested = false;

document.addEventListener('DOMContentLoaded', init);

function init() {
  el.title = document.getElementById('watchTitle');
  el.kind = document.getElementById('watchKind');
  el.meta = document.getElementById('watchMeta');
  el.externalLink = document.getElementById('externalLink');
  el.episodeBar = document.getElementById('episodeBar');
  el.seasonSelect = document.getElementById('seasonSelect');
  el.episodeInput = document.getElementById('episodeInput');
  el.episodeCounter = document.getElementById('episodeCounter');
  el.playEpisode = document.getElementById('playEpisode');
  el.nextEpisode = document.getElementById('nextEpisode');
  el.playerFrame = document.getElementById('playerFrame');
  el.playerLoading = document.getElementById('playerLoading');
  el.loadingText = document.getElementById('loadingText');
  el.playerError = document.getElementById('playerError');
  el.playerErrorMessage = document.getElementById('playerErrorMessage');
  el.synopsis = document.getElementById('synopsis');
  el.synopsisText = document.getElementById('synopsisText');
  el.backLink = document.getElementById('backLink');
  el.sourceTabs = document.getElementById('sourceTabs');
  el.nextSource = document.getElementById('nextSource');
  el.seasonNotice = document.getElementById('seasonNotice');
  el.audioSelect = document.getElementById('audioSelect');
  el.audioHint = document.getElementById('audioHint');
  el.sourceNote = document.getElementById('sourceNote');
  el.removeRecent = document.getElementById('removeRecent');

  config = readConfig();
  sourceIndex = resolveInitialSource();
  buildSourceTabs();
  if (el.nextSource) el.nextSource.addEventListener('click', cycleSource);
  bindEvents();
  loadEpisodeIndex();
}

// Loads the per-season episode counts and the WatchPlay catalog index before
// applying the configuration. The index decides whether the WatchPlay tab can
// play this title at all; the counts decide which episode exists.
function loadEpisodeIndex() {
  const catalogIndex = fetch(WATCHPLAY_INDEX_URL, { cache: 'force-cache' })
    .then((response) => (response.ok ? response.json() : null))
    .catch(() => null);

  if (config.type === 'movie') {
    catalogIndex.then((payload) => {
      setWatchplayIndex(payload);
      applyConfig();
    });
    return;
  }

  const episodes = fetch(EPISODE_INDEX_URL, { cache: 'force-cache' })
    .then((response) => (response.ok ? response.json() : null))
    .catch(() => null);
  const known = fetch(AVAILABILITY_URL, { cache: 'force-cache' })
    .then((response) => (response.ok ? response.json() : null))
    .catch(() => null);

  Promise.all([episodes, known, catalogIndex]).then(
    ([episodePayload, availabilityPayload, catalogPayload]) => {
      const counts = episodePayload && episodePayload.items
        && episodePayload.items[String(config.tmdb)];
      if (counts && counts.length) episodeIndex = counts;

      const entry = availabilityPayload && availabilityPayload.items
        && availabilityPayload.items[String(config.tmdb)];
      availability = normalizeAvailability(entry);
      setWatchplayIndex(catalogPayload);
      applyConfig();
    }
  );
}

// Older availability files keyed the source as "vidsrc.buzz"; the player asks
// for "vidsrc". Fold both into one entry per source.
function normalizeAvailability(entry) {
  if (!entry) return null;
  if (Array.isArray(entry)) return entry.length ? { vidsrc: entry.slice() } : null;
  if (typeof entry !== 'object') return null;

  const out = {};
  Object.keys(entry).forEach((key) => {
    const source = key === 'vidsrc.buzz' ? 'vidsrc' : key;
    const list = Array.isArray(entry[key]) ? entry[key] : null;
    if (!list || !list.length) return;
    const merged = out[source] ? out[source].concat(list) : list.slice();
    out[source] = Array.from(new Set(merged)).sort((a, b) => a - b);
  });
  return Object.keys(out).length ? out : null;
}

// A positive index: an id listed here opens on WatchPlay. An id in `unknown`
// could not be probed, so WatchPlay stays available for it. Without an index
// (fetch failed), nothing is hidden.
function setWatchplayIndex(payload) {
  if (!payload || !Array.isArray(payload.movies) || !Array.isArray(payload.series)) return;
  watchplay = {
    movies: new Set(payload.movies.map(String)),
    series: new Set(payload.series.map(String)),
    unknown: new Set((payload.unknown || []).map(String))
  };
}

function watchplayHas(cfg) {
  if (!cfg || !watchplay) return true;
  if (!cfg.tmdb) return false;
  if (watchplay.unknown.has(cfg.tmdb)) return true;
  return cfg.type === 'movie'
    ? watchplay.movies.has(cfg.tmdb)
    : watchplay.series.has(cfg.tmdb);
}

function sourceAvailable(sourceId, cfg) {
  if (sourceId === 'watchplay') return watchplayHas(cfg);
  return true;
}

// VidLink carried every title WatchPlay was missing in the probe, so it is the
// first fallback; VidSrc comes second.
function fallbackSourceIndex(cfg) {
  const order = ['vidlink', 'vidsrc'];
  for (const id of order) {
    const index = SOURCES.findIndex((source) => source.id === id);
    if (index >= 0 && sourceAvailable(id, cfg)) return index;
  }
  return -1;
}

function fallbackNote(index) {
  let note = 'O WatchPlay não tem este título; abrimos no '
    + SOURCES[index].label + '.';
  if (SOURCES[index].id === 'vidlink') {
    note += ' O VidLink pode abrir um anúncio em outra aba.';
  }
  return note;
}

function readConfig() {
  const rawType = (params.get('ty') || 'movie').toLowerCase();
  const type = rawType === 'serie' ? 'series' : rawType;
  const allowed = ['movie', 'series', 'anime'];
  const resolvedType = allowed.includes(type) ? type : 'movie';

  const tmdb = (params.get('tm') || '').match(/^\d{1,12}$/);
  const imdb = (params.get('im') || '').match(/^tt\d{5,12}$/);
  const seasons = clampInt(params.get('s'), 0, 200, 0);

  return {
    type: resolvedType,
    title: cleanText(params.get('title'), 300) || 'Untitled',
    tmdb: tmdb ? tmdb[0] : '',
    imdb: imdb ? imdb[0] : '',
    year: clampInt(params.get('y'), 0, 2100, 0),
    rating: clampNumber(params.get('r'), 0, 10, 0),
    seasons: seasons,
    season: clampInt(params.get('se'), 1, 200, 1),
    episode: clampInt(params.get('ep'), 1, 999, 1),
    overview: cleanText(params.get('o'), 1200)
  };
}

function applyConfig() {
  document.title = config.title + ' \u2014 CineStream';
  el.title.textContent = config.title;
  el.kind.textContent = kindLabel(config.type);

  clampToKnownEpisodes();

  // WatchPlay only carries part of the catalog. When it cannot play this
  // title, move to a source that has it instead of opening a dead frame.
  if (SOURCES[sourceIndex] && !sourceAvailable(SOURCES[sourceIndex].id, config)) {
    const better = fallbackSourceIndex(config);
    if (better >= 0) {
      sourceFallbackNote = fallbackNote(better);
      sourceIndex = better;
      updateSourceTabs();
      updateAudioHint();
      updateSourceNote();
    }
  }

  const url = buildPlayerUrl();
  if (!url) {
    showError('This title is missing a TMDB or IMDb identifier, so the player URL could not be built.');
    updateMeta();
    updateSynopsis();
    return;
  }

  el.externalLink.href = url;
  updateSourceTabs();
  updateMeta();
  updateSynopsis();
  loadOverview();

  if (config.type !== 'movie' && knownSeasons().length) {
    setupEpisodeControls();
  }
  updateSeasonNotice();
  setupAudioControl();
  updateSourceNote();
  if (el.nextEpisode) el.nextEpisode.hidden = config.type === 'movie';
  updateNextEpisodeButton();

  applyBackLink();
  loadPlayer(url);
  rememberCurrent();
}

function setupAudioControl() {
  if (!el.audioSelect) return;
  audioMode = readAudioPref() === 'pt' ? 'pt' : 'original';
  el.audioSelect.value = audioMode;
  el.audioSelect.addEventListener('change', onAudioChange);
  updateAudioHint();
}

function seasonsOnSource(sourceId) {
  if (!availability) return null;
  const list = availability[sourceId];
  return Array.isArray(list) && list.length ? list : null;
}

// Picks the source most likely to carry `season`. A source known to list the
// season wins; then the WatchPlay when it carries the title (todas as temporadas
// são tratadas como disponíveis nele); depois VidLink, que tem catálogo de TV
// mais amplo que o padrão; então qualquer fonte não mapeada. Retorna -1 quando
// toda fonte é conhecida por não tê-lo.
function pickSourceForSeason(season) {
  for (let index = 0; index < SOURCES.length; index += 1) {
    const list = seasonsOnSource(SOURCES[index].id);
    if (list && list.includes(season)) return index;
  }
  const watchplay = SOURCES.findIndex((source) => source.id === 'watchplay');
  if (watchplay >= 0 && sourceAvailable('watchplay', config)) return watchplay;
  const vidlink = SOURCES.findIndex((source) => source.id === 'vidlink');
  if (vidlink >= 0 && sourceAvailable('vidlink', config)) return vidlink;
  for (let index = 0; index < SOURCES.length; index += 1) {
    if (!seasonsOnSource(SOURCES[index].id)) return index;
  }
  return -1;
}

// Keeps the requested season and episode inside what actually exists.
function clampToKnownEpisodes() {
  if (config.type === 'movie') return;

  // A season with no server behind it opens on a black frame. Move to a source
  // that carries this season before considering a season change, because a
  // missing season on one source usually exists on another.
  const current = SOURCES[sourceIndex].id;
  const here = seasonsOnSource(current);
  const watchplayCarries = current === 'watchplay' && sourceAvailable(current, config);

  if (watchplayCarries) {
    // WatchPlay não expõe lista de temporadas; se o título está nele, consideramos
    // a temporada pedida disponível e seguimos adiante.
  } else if (here && !here.includes(config.season)) {
    const better = pickSourceForSeason(config.season);
    if (better >= 0 && better !== sourceIndex) {
      seasonNotice = 'A temporada ' + config.season + ' não está no ' + SOURCES[sourceIndex].label
        + '; abrimos no ' + SOURCES[better].label + '.';
      sourceFallbackNote = '';
      sourceIndex = better;
      updateSourceTabs();
      updateAudioHint();
      updateSourceNote();
    } else {
      const next = here.find((season) => season >= config.season) || here[0];
      if (next && next !== config.season) {
        seasonNotice = 'A temporada ' + config.season + ' não tem fonte neste catálogo; '
          + 'abrimos a temporada ' + next + '.';
        config.season = next;
      }
    }
  }

  if (!episodeIndex) {
    updateSeasonNotice();
    return;
  }

  const seasons = knownSeasons();
  if (!seasons.length) return;

  const lastSeason = seasons[seasons.length - 1];
  if (config.season > lastSeason) config.season = lastSeason;
  if (!seasons.includes(config.season)) config.season = seasons[0];

  const count = seasonEpisodeCount(config.season);
  if (count && config.episode > count) config.episode = count;
}

function updateSeasonNotice() {
  if (!el.seasonNotice) return;
  if (!seasonNotice) {
    el.seasonNotice.hidden = true;
    el.seasonNotice.textContent = '';
    return;
  }
  el.seasonNotice.textContent = seasonNotice;
  el.seasonNotice.hidden = false;
}

function rememberCurrent() {
  if (!config || !window.CineStreamRecent) return;
  if (!config.tmdb && !config.imdb) return;
  if (!buildPlayerUrl()) return;

  const entry = CineStreamRecent.remember({
    type: config.type,
    title: config.title,
    tm: config.tmdb,
    im: config.imdb,
    year: config.year,
    rating: config.rating,
    seasons: config.seasons,
    poster: params.get('p') || '',
    season: config.season,
    episode: config.episode
  });

  if (!entry) return;
  lastRecentKey = CineStreamRecent.keyOf(entry);
  if (el.removeRecent) el.removeRecent.hidden = false;
}

function removeCurrentRecent() {
  if (!lastRecentKey || !window.CineStreamRecent) return;
  CineStreamRecent.removeKey(lastRecentKey);
  if (el.removeRecent) el.removeRecent.hidden = true;
}

function setupEpisodeControls() {
  el.episodeBar.hidden = false;

  const seasons = knownSeasons();
  el.seasonSelect.replaceChildren();
  for (const season of seasons) {
    const option = document.createElement('option');
    option.value = String(season);
    const count = seasonEpisodeCount(season);
    option.textContent = count ? 'Season ' + season + ' (' + count + ')' : 'Season ' + season;
    el.seasonSelect.appendChild(option);
  }

  el.seasonSelect.value = String(config.season);
  el.episodeInput.value = String(config.episode);
  el.episodeInput.max = String(seasonEpisodeCount(config.season) || 999);
  updateEpisodeCounter();
  updateNextEpisodeButton();
}

function knownSeasons() {
  const counts = episodeIndex || [];
  const seasons = [];
  for (let index = 0; index < counts.length; index += 1) {
    if (counts[index] > 0) seasons.push(index + 1);
  }
  if (seasons.length) return seasons;

  const fallback = [];
  for (let season = 1; season <= Math.max(1, config.seasons); season += 1) {
    fallback.push(season);
  }
  return fallback;
}

function seasonEpisodeCount(season) {
  if (!episodeIndex) return 0;
  return Number(episodeIndex[season - 1]) || 0;
}

// Returns the season/episode the "Next episode" button would open, or null
// when the current episode is the last one of the last season.
function nextEpisodeTarget() {
  if (!config || config.type === 'movie') return null;

  const count = seasonEpisodeCount(config.season);

  // Without a known season length there is no last episode to roll over
  // from, so the button stays inside the current season.
  if (!count) {
    return config.episode < 999
      ? { season: config.season, episode: config.episode + 1 }
      : null;
  }

  if (config.episode < count) {
    return { season: config.season, episode: config.episode + 1 };
  }

  const seasons = knownSeasons();
  const position = seasons.indexOf(config.season);
  const nextSeason = position >= 0 ? seasons[position + 1] : 0;
  if (!nextSeason) return null;
  return { season: nextSeason, episode: 1 };
}

function updateNextEpisodeButton() {
  if (!el.nextEpisode) return;
  if (!config || config.type === 'movie') return;
  const target = nextEpisodeTarget();
  if (!target) {
    el.nextEpisode.disabled = true;
    el.nextEpisode.textContent = 'No more episodes';
    el.nextEpisode.title = 'This is the last episode of the last season.';
    return;
  }
  el.nextEpisode.disabled = false;
  el.nextEpisode.textContent = 'Next episode';
  el.nextEpisode.title = target.season === config.season
    ? 'Play S' + target.season + 'E' + target.episode
    : 'Continue with S' + target.season + 'E' + target.episode;
}

function syncEpisodeControls() {
  const count = seasonEpisodeCount(config.season);
  el.episodeInput.max = String(count || 999);
  if (count && config.episode > count) {
    config.episode = count;
    el.episodeInput.value = String(count);
  }
  updateEpisodeCounter();
  updateNextEpisodeButton();
}

function updateEpisodeCounter() {
  if (!el.episodeCounter) return;
  const count = seasonEpisodeCount(config.season);
  el.episodeCounter.textContent = count
    ? 'Episode ' + config.episode + ' of ' + count
    : '';
  el.episodeCounter.hidden = !count;
}

function bindEvents() {
  el.playEpisode.addEventListener('click', applyEpisode);
  if (el.nextEpisode) el.nextEpisode.addEventListener('click', playNextEpisode);
  if (el.removeRecent) el.removeRecent.addEventListener('click', removeCurrentRecent);
  el.seasonSelect.addEventListener('change', onSeasonChange);
  el.episodeInput.addEventListener('change', applyEpisode);
  el.episodeInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      applyEpisode();
    }
  });

  el.playerFrame.addEventListener('load', () => {
    if (!/^https?:\/\//.test(el.playerFrame.src)) return;
    window.clearTimeout(loadTimer);
    el.playerLoading.hidden = true;
    el.playerFrame.hidden = false;
  });
}

function onSeasonChange() {
  seasonNotice = '';
  const seasons = knownSeasons();
  const lastSeason = seasons.length ? seasons[seasons.length - 1] : Math.max(1, config.seasons);
  const season = clampInt(el.seasonSelect.value, 1, lastSeason, 1);
  const changed = season !== config.season;
  config.season = season;

  // Picking another season starts it from its first episode.
  const count = seasonEpisodeCount(season);
  if (changed || !count || config.episode > count) {
    config.episode = 1;
  }
  el.episodeInput.value = String(config.episode);
  el.episodeInput.max = String(count || 999);
  updateEpisodeCounter();
  updateNextEpisodeButton();

  applyEpisode();
}

// Advances one episode. On the last episode of a season it rolls over to
// the first episode of the next season, so the button keeps working through
// the whole series.
function playNextEpisode() {
  if (!config || config.type === 'movie') return;

  const target = nextEpisodeTarget();
  if (!target) {
    updateNextEpisodeButton();
    return;
  }

  config.season = target.season;
  config.episode = target.episode;
  el.seasonSelect.value = String(target.season);
  el.episodeInput.value = String(target.episode);
  el.episodeInput.max = String(seasonEpisodeCount(target.season) || 999);
  updateEpisodeCounter();

  applyEpisode();
}

function applyEpisode() {
  const seasons = knownSeasons();
  const lastSeason = seasons.length ? seasons[seasons.length - 1] : Math.max(1, config.seasons);
  const season = clampInt(el.seasonSelect.value, 1, lastSeason, 1);
  const count = seasonEpisodeCount(season);
  const episode = clampInt(el.episodeInput.value, 1, count || 999, 1);

  el.seasonSelect.value = String(season);
  el.episodeInput.value = String(episode);
  el.episodeInput.max = String(count || 999);
  config.season = season;
  config.episode = episode;
  updateEpisodeCounter();
  updateNextEpisodeButton();

  const url = buildPlayerUrl();
  if (!url) {
    showError('The player URL could not be built for this episode.');
    return;
  }

  el.externalLink.href = url;
  updateSourceTabs();
  updateUrl();
  updateMeta();
  loadPlayer(url);
  rememberCurrent();
}

function loadPlayer(url) {
  window.clearTimeout(loadTimer);
  el.playerError.hidden = true;
  el.playerLoading.hidden = false;
  el.playerFrame.hidden = true;
  el.loadingText.textContent = 'Loading player...';

  el.playerFrame.src = url;

  loadTimer = window.setTimeout(() => {
    el.loadingText.textContent = 'Still loading... If it does not start, use “Try another source” above or open it in a new tab.';
  }, 12000);
}

function buildPlayerUrl() {
  const source = SOURCES[sourceIndex];
  if (!source) return '';
  let url = '';
  if (config.type === 'movie') {
    const id = config.tmdb || config.imdb;
    url = id ? source.url(config) : '';
  } else {
    url = config.tmdb ? source.url(config) : '';
  }
  return applyAudioPreference(url, source.id);
}

// Each player takes the language preference in its own way:
//   VidSrc  reads ?ad= and matches it against the audio tracks of the
//           server, so a Portuguese track wins when the upstream carries one.
//   VidLink reads ?multiLang= and opens the multi language menu, which is
//           where the Portuguese subtitle track lives.
//   WatchPlay serves the original audio only.
function applyAudioPreference(url, sourceId) {
  if (!url || audioMode !== 'pt') return url;
  const separator = url.includes('?') ? '&' : '?';
  if (sourceId === 'vidsrc') return url + separator + 'ad=pt';
  if (sourceId === 'vidlink') return url + separator + 'multiLang=true';
  return url;
}

function readAudioPref() {
  try {
    return window.localStorage.getItem(AUDIO_PREFS_KEY) || 'original';
  } catch (err) {
    return 'original';
  }
}

function saveAudioPref(value) {
  try {
    window.localStorage.setItem(AUDIO_PREFS_KEY, value);
  } catch (err) {
    /* private mode: the choice just does not survive the reload */
  }
}

// Tells the viewer where the Portuguese track actually is, per source.
// VidLink runs a popunder script that opens an ad tab when the viewer plays,
// pauses or seeks. The frame cannot be sandboxed, because the player refuses
// to run without its own origin. The note tells the viewer what to expect.
function updateSourceNote() {
  if (!el.sourceNote) return;
  if (sourceFallbackNote) {
    el.sourceNote.textContent = sourceFallbackNote;
    el.sourceNote.hidden = false;
    return;
  }
  const source = SOURCES[sourceIndex];
  if (source && source.id === 'vidlink') {
    el.sourceNote.textContent = 'O player do VidLink pode abrir um anúncio em outra aba '
      + 'depois que você começa a assistir. Feche essa aba e volte aqui: o filme continua.';
    el.sourceNote.hidden = false;
    return;
  }
  el.sourceNote.hidden = true;
  el.sourceNote.textContent = '';
}

function updateAudioHint() {
  if (!el.audioHint) return;
  const source = SOURCES[sourceIndex];
  const sourceId = source ? source.id : '';
  let text = '';
  if (audioMode === 'pt') {
    if (sourceId === 'vidsrc') {
      text = 'O VidSrc procura a trilha em português no servidor escolhido. '
        + 'Quando o servidor não tem dublagem, o áudio fica no original.';
    } else if (sourceId === 'vidlink') {
      text = 'No player do VidLink, abra o menu de engrenagem e escolha a faixa '
        + '“Português” para a legenda brasileira.';
    } else {
      text = 'O WatchPlay entrega apenas o áudio original.';
    }
  } else {
    text = 'Escolha “Português (BR)” para procurar dublagem; a legenda '
      + 'brasileira do VidLink fica no menu de engrenagem do player.';
  }
  el.audioHint.textContent = text;
}

function onAudioChange() {
  audioMode = el.audioSelect.value === 'pt' ? 'pt' : 'original';
  saveAudioPref(audioMode);
  updateAudioHint();
  const url = buildPlayerUrl();
  if (!url) return;

  // O WatchPlay não recebe parâmetro de idioma: entregar "pt" nele recarrega
  // o frame com a mesma URL, só gerando atraso. Se o viewer pediu português,
  // movemos para o VidSrc (que aceita ?ad=pt) em vez de recarregar à toa.
  const source = SOURCES[sourceIndex];
  if (audioMode === 'pt' && source && source.id === 'watchplay') {
    const vidsrc = SOURCES.findIndex((s) => s.id === 'vidsrc');
    if (vidsrc >= 0) {
      selectSource(vidsrc);
      return;
    }
  }

  if (el.externalLink.href !== url) el.externalLink.href = url;
  loadPlayer(url);
}

function resolveInitialSource() {
  const requested = params.get('src');
  const saved = readSourcePref();
  const wanted = requested || saved;
  const index = SOURCES.findIndex((source) => source.id === wanted);
  return index >= 0 ? index : 0;
}

function readSourcePref() {
  try {
    return window.localStorage.getItem(SOURCE_PREFS_KEY) || '';
  } catch (error) {
    return '';
  }
}

function saveSourcePref() {
  try {
    window.localStorage.setItem(SOURCE_PREFS_KEY, SOURCES[sourceIndex].id);
  } catch (error) {
    // Private mode; the choice simply does not persist.
  }
}

function buildSourceTabs() {
  if (!el.sourceTabs) return;
  el.sourceTabs.replaceChildren();
  SOURCES.forEach((source, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'source-tab';
    button.dataset.source = source.id;
    button.textContent = source.label;
    button.addEventListener('click', () => selectSource(index));
    el.sourceTabs.appendChild(button);
  });
  updateSourceTabs();
}

function updateSourceTabs() {
  if (!el.sourceTabs) return;
  Array.from(el.sourceTabs.children).forEach((button, index) => {
    const source = SOURCES[index];
    const active = index === sourceIndex;
    const available = !config || !source || sourceAvailable(source.id, config);
    button.classList.toggle('is-active', active);
    button.classList.toggle('is-unavailable', !available);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
    button.title = available ? '' : 'Este título não está no WatchPlay; abre no VidLink.';
    button.setAttribute('aria-label', available
      ? source.label
      : source.label + ' — título indisponível, abre no VidLink');
  });
}

function selectSource(index) {
  if (!SOURCES[index]) return;

  const requested = SOURCES[index];
  let target = index;
  sourceFallbackNote = '';
  if (!sourceAvailable(requested.id, config)) {
    const better = fallbackSourceIndex(config);
    if (better < 0) {
      updateSourceTabs();
      updateSourceNote();
      return;
    }
    target = better;
    sourceFallbackNote = fallbackNote(better);
  }

  if (target === sourceIndex) {
    updateSourceTabs();
    updateSourceNote();
    return;
  }

  sourceIndex = target;
  if (target === index) saveSourcePref();
  updateSourceTabs();
  updateAudioHint();
  updateSourceNote();
  const url = buildPlayerUrl();
  if (!url) {
    showError('This title is missing the identifier this source needs.');
    return;
  }
  el.externalLink.href = url;
  updateUrl();
  loadPlayer(url);
}

function cycleSource() {
  if (!config) return;
  for (let step = 1; step <= SOURCES.length; step += 1) {
    const index = (sourceIndex + step) % SOURCES.length;
    if (sourceAvailable(SOURCES[index].id, config)) {
      selectSource(index);
      return;
    }
  }
}

function updateMeta() {
  const parts = [];
  if (config.year) parts.push(String(config.year));
  if (config.rating > 0) parts.push({ text: config.rating.toFixed(1) + ' / 10', className: 'rating' });
  if (config.type !== 'movie') {
    if (config.seasons > 0) {
      parts.push(config.season + 'x' + String(config.episode).padStart(2, '0'));
    } else if (config.seasons) {
      parts.push(config.seasons === 1 ? '1 season' : config.seasons + ' seasons');
    }
  }

  el.meta.replaceChildren();
  parts.forEach((part, index) => {
    if (index > 0) {
      const dot = document.createElement('span');
      dot.className = 'dot';
      el.meta.appendChild(dot);
    }
    if (typeof part === 'string') {
      const span = document.createElement('span');
      span.textContent = part;
      el.meta.appendChild(span);
    } else {
      const span = document.createElement('span');
      span.className = part.className;
      span.textContent = part.text;
      el.meta.appendChild(span);
    }
  });
}

// The catalog no longer carries overviews: they live in 16 small shards and
// are fetched only when a watch page opens.
async function loadOverview() {
  if (config.overview || !config.tmdb || overviewRequested) return;
  overviewRequested = true;
  try {
    const shard = Number(config.tmdb) % OVERVIEW_SHARDS;
    const response = await fetch('data/overviews-' + shard + '.json',
      { cache: 'force-cache' });
    if (!response.ok) return;
    const payload = await response.json();
    const text = payload && payload.items && payload.items[String(config.tmdb)];
    if (!text) return;
    config.overview = text;
    updateSynopsis();
  } catch (error) {
    // Synopsis is optional; playback never waits for it.
  }
}

function updateSynopsis() {
  if (!config.overview) {
    el.synopsis.hidden = true;
    return;
  }
  el.synopsisText.textContent = config.overview;
  el.synopsis.hidden = false;
}

function updateUrl() {
  const url = new URL(window.location.href);
  url.searchParams.set('se', String(config.season));
  url.searchParams.set('ep', String(config.episode));
  url.searchParams.set('src', SOURCES[sourceIndex].id);
  history.replaceState(null, '', url);
}

function applyBackLink() {
  if (!document.referrer) return;
  try {
    const referrer = new URL(document.referrer);
    if (referrer.origin === window.location.origin) {
      el.backLink.href = referrer.pathname + referrer.search + referrer.hash;
    }
  } catch (error) {
    // Ignore malformed referrers and keep the default catalog link.
  }
}

function showError(message) {
  window.clearTimeout(loadTimer);
  el.playerLoading.hidden = true;
  el.playerFrame.hidden = true;
  el.playerErrorMessage.textContent = message;
  el.playerError.hidden = false;
  el.externalLink.hidden = true;
  el.episodeBar.hidden = true;
}

function kindLabel(type) {
  if (type === 'series') return 'Series';
  if (type === 'anime') return 'Anime';
  return 'Movie';
}

function cleanText(value, maxLength) {
  if (!value) return '';
  return String(value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function clampInt(value, min, max, fallback) {
  const number = Number.parseInt(value, 10);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function clampNumber(value, min, max, fallback) {
  const number = Number.parseFloat(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}
