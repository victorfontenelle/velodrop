const $ = (id) => document.getElementById(id);

const state = {
  settings: null,
  engine: null,
  cookiesInfo: null,
  media: null,
  analyzing: false,
  selectedMode: 'video',
  selectedResolution: '1080',
  selectedAudioFormat: 'mp3',
  selectedAudioQuality: '320',
  selectedGifFormat: 'gif',
  selectedGifPreset: 'balanced',
  jobs: [],
  history: [],
  activeWorkspaceTab: 'queue',
  activeSettingsTab: 'general',
  historyFilter: '',
  lastAnalyzeUrl: ''
};

// ============================================================
// Utilitários
// ============================================================

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0 || !Number.isFinite(bytes)) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = bytes;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(val >= 100 ? 0 : 1)} ${units[i]}`;
}

function formatSpeed(bps) {
  if (!bps || bps <= 0 || !Number.isFinite(bps)) return '';
  return `${formatBytes(bps)}/s`;
}

function formatDuration(sec) {
  if (!sec || sec <= 0 || !Number.isFinite(sec)) return '';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
}

function formatCount(n) {
  if (!n || n <= 0) return '';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace('.', ',')}M visualizações`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace('.', ',')} mil visualizações`;
  return `${n} visualizações`;
}

function formatDateShort(ts) {
  if (!ts) return '';
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    }).format(new Date(ts));
  } catch {
    return '';
  }
}

function thumbProxyUrl(url) {
  if (!url) return '';
  return `/api/thumb?url=${encodeURIComponent(url)}`;
}

function detectClientPlatform(raw) {
  const txt = String(raw || '').trim().toLowerCase();
  if (!txt) return null;
  if (txt.includes('youtube.com') || txt.includes('youtu.be')) {
    return { id: 'youtube', label: 'YouTube' };
  }
  if (txt.includes('instagram.com') || txt.includes('instagr.am')) {
    return { id: 'instagram', label: 'Instagram' };
  }
  if (txt.includes('tiktok.com')) {
    return { id: 'tiktok', label: 'TikTok' };
  }
  if (txt.includes('x.com/') || txt.includes('twitter.com')) {
    return { id: 'other', label: 'X / Twitter' };
  }
  if (txt.includes('reddit.com') || txt.includes('redd.it')) {
    return { id: 'other', label: 'Reddit' };
  }
  if (txt.includes('twitch.tv')) {
    return { id: 'other', label: 'Twitch' };
  }
  if (txt.includes('facebook.com') || txt.includes('fb.watch')) {
    return { id: 'other', label: 'Facebook' };
  }
  if (/^https?:\/\//.test(txt)) {
    return { id: 'other', label: 'Web' };
  }
  return null;
}

function showToast(message, type = 'info', duration = 3600) {
  const container = $('toastContainer');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span class="toast-dot"></span><span>${escapeHtml(message)}</span>`;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(8px)';
    el.style.transition = 'all 0.2s ease';
    setTimeout(() => el.remove(), 220);
  }, duration);
}

async function apiFetch(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && data.ok === undefined) {
    throw new Error(data.error || `Erro HTTP ${res.status}`);
  }
  return { status: res.status, ok: res.ok, data };
}

// ============================================================
// Tema & Ambiente por Plataforma
// ============================================================

function applyTheme(theme) {
  const mode = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = mode;
  $('themeIconSun').classList.toggle('hidden', mode !== 'dark');
  $('themeIconMoon').classList.toggle('hidden', mode === 'dark');
}

function applyPlatformAmbient(platformId) {
  const valid = ['youtube', 'instagram', 'tiktok'].includes(platformId) ? platformId : 'default';
  document.documentElement.dataset.platform = valid;
}

function syncUrlInputVisuals() {
  const val = $('urlInput').value.trim();
  $('clearUrlBtn').classList.toggle('hidden', !val);
  const detected = detectClientPlatform(val);
  const badge = $('detectedPlatformBadge');

  if (detected) {
    badge.textContent = detected.label;
    badge.classList.remove('hidden');
    applyPlatformAmbient(detected.id);
  } else {
    badge.classList.add('hidden');
    if (!state.media) applyPlatformAmbient('default');
  }
}

// ============================================================
// Bootstrap & SSE
// ============================================================

async function bootstrap() {
  try {
    const { data } = await apiFetch('/api/health');
    state.settings = data.settings;
    state.engine = data.engine;
    state.cookiesInfo = data.cookiesInfo;
    state.jobs = data.queue?.jobs || [];
    state.history = data.queue?.history || [];

    applyTheme(state.settings.theme);
    renderEngineStatus();
    renderFolderChips();
    renderQueue();
    renderHistory();

    state.selectedAudioFormat = state.settings.audioFormat || 'mp3';
    state.selectedAudioQuality = state.settings.audioQuality || '320';
    state.selectedResolution = state.settings.defaultResolution || '1080';

    connectSse();

    // Verifica discretamente se existe atualização do yt-dlp
    if (state.settings.autoCheckUpdates) {
      checkUpdateSilent();
    }
  } catch (err) {
    showToast(`Falha ao conectar com o servidor local: ${err.message}`, 'error', 6000);
  }
}

function connectSse() {
  const es = new EventSource('/api/events');

  es.addEventListener('queue:sync', (ev) => {
    const payload = JSON.parse(ev.data);
    state.jobs = payload.jobs || [];
    state.history = payload.history || [];
    renderQueue();
    renderHistory();
  });

  es.addEventListener('job:update', (ev) => {
    const job = JSON.parse(ev.data);
    const idx = state.jobs.findIndex((j) => j.id === job.id);
    const prevStatus = idx >= 0 ? state.jobs[idx].status : null;
    if (idx >= 0) {
      state.jobs[idx] = job;
    } else {
      state.jobs.unshift(job);
    }
    renderQueue();

    if (prevStatus !== 'completed' && job.status === 'completed') {
      showToast(`Concluído: ${job.title.slice(0, 48)}`, 'success');
    } else if (prevStatus !== 'error' && job.status === 'error') {
      showToast(`Erro no download: ${job.stage}`, 'error', 5000);
    }
  });

  es.addEventListener('job:remove', (ev) => {
    const { id } = JSON.parse(ev.data);
    state.jobs = state.jobs.filter((j) => j.id !== id);
    renderQueue();
  });

  es.addEventListener('history:update', (ev) => {
    state.history = JSON.parse(ev.data) || [];
    renderHistory();
  });

  es.addEventListener('engine:update', (ev) => {
    const p = JSON.parse(ev.data);
    $('engineUpdateProgressWrap').classList.remove('hidden');
    $('engineUpdateBar').style.width = `${p.progress || 0}%`;
    $('engineUpdatePct').textContent = `${p.progress || 0}%`;
    $('engineUpdateStatusMsg').textContent = p.message || '';
  });

  es.onerror = () => {
    // EventSource reconecta automaticamente
  };
}

async function checkUpdateSilent() {
  try {
    const { data } = await apiFetch('/api/engine/check-update');
    if (data.hasUpdate) {
      $('settingsUpdateDot').classList.remove('hidden');
      $('engineUpdateStatusMsg').textContent = `Nova versão disponível: yt-dlp ${data.latest} (atual: ${data.current}).`;
    }
  } catch {
    // silencioso
  }
}

function renderEngineStatus() {
  const e = state.engine;
  const dot = $('engineStatusDot');
  const txt = $('engineStatusText');
  if (!e) return;

  if (e.ready) {
    dot.className = 'status-dot ok';
    txt.textContent = `yt-dlp ${e.ytdlp.version} • FFmpeg OK`;
  } else {
    dot.className = 'status-dot err';
    txt.textContent = 'Motor incompleto';
  }

  $('diagYtDlpVer').textContent = e.ytdlp?.version || 'Não instalado';
  $('diagFfmpegVer').textContent = e.ffmpeg?.version || 'Não instalado';
  if ($('diagJsName')) $('diagJsName').textContent = e.jsRuntime?.name || 'JS Runtime';
  $('diagNodeVer').textContent = e.jsRuntime?.version || '—';
}

function renderFolderChips() {
  if (!state.settings) return;
  $('heroFolderPath').textContent = state.settings.downloadDir;
  $('setDownloadDir').value = state.settings.downloadDir;
}

// ============================================================
// Análise de Link & Estúdio de Preview
// ============================================================

async function analyzeUrl(rawUrl, options = {}) {
  const url = String(rawUrl || $('urlInput').value || '').trim();
  if (!url) {
    showToast('Cole um link primeiro.', 'error');
    $('urlInput').focus();
    return;
  }

  state.lastAnalyzeUrl = url;
  state.analyzing = true;
  setAnalyzeLoading(true);
  hideAnalyzeError();
  $('mediaStudio').classList.add('hidden');
  $('analyzeSkeleton').classList.remove('hidden');

  try {
    const { ok, data } = await apiFetch('/api/analyze', {
      method: 'POST',
      body: JSON.stringify({ url, includePlaylist: Boolean(options.includePlaylist) })
    });

    if (!ok || !data.ok) {
      showAnalyzeError(data.details || { title: 'Falha ao analisar link', message: data.error });
      return;
    }

    state.media = data.data;
    renderMediaStudio(state.media);
  } catch (err) {
    showAnalyzeError({
      title: 'Erro de comunicação',
      message: err.message || 'Não foi possível analisar este link.'
    });
  } finally {
    state.analyzing = false;
    setAnalyzeLoading(false);
    $('analyzeSkeleton').classList.add('hidden');
  }
}

function setAnalyzeLoading(loading) {
  $('analyzeBtn').disabled = loading;
  $('analyzeSpinner').classList.toggle('hidden', !loading);
  $('analyzeArrowIcon').classList.toggle('hidden', loading);
  $('analyzeBtnLabel').textContent = loading ? 'Analisando...' : 'Analisar';
}

function hideAnalyzeError() {
  $('analyzeErrorCard').classList.add('hidden');
}

function showAnalyzeError(details) {
  $('analyzeErrorTitle').textContent = details.title || 'Não foi possível analisar o link';
  $('analyzeErrorMessage').textContent = details.message || 'Verifique o link e tente novamente.';

  const sug = details.suggestion || 'none';
  $('errorOpenCookiesBtn').classList.toggle('hidden', sug !== 'open_cookies');
  $('errorUpdateEngineBtn').classList.toggle('hidden', sug !== 'update_engine');
  $('analyzeErrorCard').classList.remove('hidden');
}

function renderMediaStudio(media) {
  applyPlatformAmbient(media.platform?.id);

  // Thumbnail com proxy seguro
  const img = $('previewThumb');
  const fallback = $('previewThumbFallback');
  if (media.thumbnail) {
    img.src = thumbProxyUrl(media.thumbnail);
    img.classList.remove('hidden');
    fallback.classList.add('hidden');
    img.onerror = () => {
      img.classList.add('hidden');
      fallback.classList.remove('hidden');
    };
  } else {
    img.classList.add('hidden');
    fallback.classList.remove('hidden');
  }

  $('previewPlatformTag').textContent = media.platform?.name || 'Web';
  const durStr = formatDuration(media.duration);
  $('previewDurationTag').textContent = durStr || (media.isPlaylist ? `${media.entryCount} itens` : 'Mídia');

  // Badge "Sem marca d'água" para TikTok
  const isTikTok = media.platform?.id === 'tiktok';
  $('previewWatermarkTag').classList.toggle('hidden', !(isTikTok && media.watermarkFreeAvailable));

  $('previewTitle').textContent = media.title || 'Vídeo sem título';
  $('previewUploader').textContent = media.uploader || media.platform?.name || '';

  const viewsStr = formatCount(media.viewCount);
  $('previewViews').textContent = viewsStr;
  $('previewViews').classList.toggle('hidden', !viewsStr);

  const orientEl = $('previewOrientation');
  if (media.orientation === 'vertical') {
    orientEl.textContent = 'Vertical 9:16';
    orientEl.classList.remove('hidden');
  } else {
    orientEl.classList.add('hidden');
  }

  // Aviso opcional (ex: fallback de cookies)
  const warnBox = $('previewWarningBox');
  if (media.warning) {
    warnBox.textContent = media.warning;
    warnBox.classList.remove('hidden');
  } else {
    warnBox.classList.add('hidden');
  }

  // Banner de playlist / carrossel
  const plBanner = $('playlistBanner');
  const plSwitchBtn = $('playlistSwitchBtn');
  if (media.isPlaylist) {
    $('playlistBannerTitle').textContent = media.isCarousel
      ? `Carrossel com ${media.entryCount} vídeos`
      : `Playlist com ${media.entryCount} vídeos`;
    $('playlistBannerSub').textContent = 'Todos os vídeos serão salvos organizados em uma pasta dedicada.';
    plSwitchBtn.classList.add('hidden');
    plBanner.classList.remove('hidden');
  } else if (media.hasPlaylistParam) {
    $('playlistBannerTitle').textContent = 'Este link faz parte de uma playlist';
    $('playlistBannerSub').textContent = 'Por padrão, apenas este vídeo será baixado.';
    plSwitchBtn.classList.remove('hidden');
    plBanner.classList.remove('hidden');
  } else {
    plBanner.classList.add('hidden');
  }

  // Resoluções disponíveis
  const resolutions = media.resolutions || [];
  const preferredRes = state.settings?.defaultResolution || '1080';
  const exactMatch = resolutions.find((r) => r.resolution === preferredRes);
  if (exactMatch) {
    state.selectedResolution = exactMatch.resolution;
  } else if (resolutions.length > 0) {
    // Escolhe a melhor <= 1080 se padrão for 1080, ou a mais alta disponível
    const targetNum = Number(preferredRes);
    const closest = Number.isFinite(targetNum)
      ? resolutions.find((r) => Number(r.resolution) <= targetNum) || resolutions[0]
      : resolutions[0];
    state.selectedResolution = closest.resolution;
  } else {
    state.selectedResolution = 'best';
  }

  renderResolutionCards(resolutions);

  // Toggles inteligentes
  $('optRemoveWatermark').checked = Boolean(state.settings?.removeWatermark ?? true);
  $('toggleWatermarkWrap').classList.toggle('highlight-emerald', isTikTok);
  $('optCompatMp4').checked = Boolean(state.settings?.compatibilityMp4 ?? true);
  $('optEmbedMetaVideo').checked = Boolean(state.settings?.embedMetadata ?? true);
  $('optEmbedThumbAudio').checked = Boolean(state.settings?.embedThumbnail ?? true);
  $('optEmbedMetaAudio').checked = Boolean(state.settings?.embedMetadata ?? true);

  $('optEmbedSubs').checked = false;
  $('subsHintText').textContent = media.subtitlesAvailable
    ? media.hasPortugueseSubs
      ? 'Legenda em Português disponível ✓'
      : 'Legendas detectadas ✓'
    : 'Nenhuma legenda detectada';

  // Estimativa de áudio
  $('audioSizeHint').textContent = media.audioEstimateBytes
    ? `Estimado ~${formatBytes(media.audioEstimateBytes)}`
    : 'Extração via FFmpeg';

  // Limpa campos de trim ao analisar novo link e define trecho seguro padrão pro GIF
  $('trimStartInput').value = '';
  $('trimEndInput').value = '';
  $('trimAccordion').open = false;

  const vidDur = Number(media.duration || 0);
  $('gifStartInput').value = '00:00';
  if (vidDur > 0 && vidDur <= 10) {
    $('gifEndInput').value = formatTimecodeSec(vidDur);
    setActiveQuickGifDur('full');
  } else {
    $('gifEndInput').value = '00:06';
    setActiveQuickGifDur('6');
  }
  $('gifDurationHint').textContent = vidDur > 0
    ? `Vídeo tem ${formatDuration(vidDur)} • Ideal: 3 a 8s`
    : 'Ideal: 3 a 8 segundos';

  setMode(state.selectedMode);
  syncAudioChoiceVisuals();
  syncGifChoiceVisuals();
  updateDownloadCtaLabel();

  $('mediaStudio').classList.remove('hidden');
}

function renderResolutionCards(resolutions) {
  const grid = $('resolutionGrid');
  grid.innerHTML = '';

  for (const r of resolutions) {
    const active = r.resolution === state.selectedResolution;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `res-card ${active ? 'active' : ''}`;
    btn.dataset.res = r.resolution;

    const mainText = r.resolution === 'best' ? 'Máxima' : `${r.resolution}p`;
    const fpsText = r.fps && r.fps >= 50 ? `${r.fps}fps` : '';
    const sizeText = r.estimatedBytes ? `~${formatBytes(r.estimatedBytes)}` : '';
    const subParts = [fpsText, sizeText].filter(Boolean).join(' • ') || r.label || 'MP4';

    btn.innerHTML = `
      <div class="res-card-top">
        <span class="res-main">${escapeHtml(mainText)}</span>
        <span class="res-tag">${escapeHtml(r.tag || 'HD')}</span>
      </div>
      <span class="res-sub mono">${escapeHtml(subParts)}</span>
    `;

    btn.addEventListener('click', () => {
      state.selectedResolution = r.resolution;
      grid.querySelectorAll('.res-card').forEach((c) => c.classList.remove('active'));
      btn.classList.add('active');
      updateDownloadCtaLabel();
    });

    grid.appendChild(btn);
  }
}

function parseTimecodeSec(val) {
  const s = String(val || '').trim();
  if (!s) return 0;
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  const parts = s.split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function formatTimecodeSec(totalSec) {
  const s = Math.max(0, Math.round(Number(totalSec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

function setActiveQuickGifDur(durKey) {
  document.querySelectorAll('.quick-chip[data-gif-dur]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.gifDur === String(durKey));
  });
}

function applyQuickGifDuration(durKey) {
  const vidDur = Number(state.media?.duration || 0);
  if (durKey === 'full') {
    $('gifStartInput').value = '00:00';
    $('gifEndInput').value = vidDur > 0 ? formatTimecodeSec(Math.min(vidDur, 30)) : '';
    if (vidDur > 30) {
      showToast('Para manter o GIF compatível com WhatsApp, o limite rápido foi ajustado para 30s (você pode editar manualmente).', 'info', 4500);
    }
    setActiveQuickGifDur('full');
    updateDownloadCtaLabel();
    return;
  }
  const addSec = Number(durKey) || 6;
  const startSec = parseTimecodeSec($('gifStartInput').value);
  let endSec = startSec + addSec;
  if (vidDur > 0 && endSec > vidDur) endSec = vidDur;
  if (!$('gifStartInput').value.trim()) $('gifStartInput').value = '00:00';
  $('gifEndInput').value = formatTimecodeSec(endSec);
  setActiveQuickGifDur(String(addSec));
  updateDownloadCtaLabel();
}

function setMode(mode) {
  state.selectedMode = mode === 'audio' ? 'audio' : mode === 'gif' ? 'gif' : 'video';
  $('modeVideoBtn').classList.toggle('active', state.selectedMode === 'video');
  $('modeAudioBtn').classList.toggle('active', state.selectedMode === 'audio');
  $('modeGifBtn').classList.toggle('active', state.selectedMode === 'gif');
  $('modeVideoBtn').setAttribute('aria-selected', String(state.selectedMode === 'video'));
  $('modeAudioBtn').setAttribute('aria-selected', String(state.selectedMode === 'audio'));
  $('modeGifBtn').setAttribute('aria-selected', String(state.selectedMode === 'gif'));

  $('videoOptionsPanel').classList.toggle('hidden', state.selectedMode !== 'video');
  $('audioOptionsPanel').classList.toggle('hidden', state.selectedMode !== 'audio');
  $('gifOptionsPanel').classList.toggle('hidden', state.selectedMode !== 'gif');
  $('trimAccordion').classList.toggle('hidden', state.selectedMode === 'gif');
  updateDownloadCtaLabel();
}

function syncAudioChoiceVisuals() {
  document.querySelectorAll('#audioFormatGrid .pill-choice').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.audioFormat === state.selectedAudioFormat);
  });
  document.querySelectorAll('#audioBitrateGrid .pill-choice').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.audioQuality === state.selectedAudioQuality);
  });

  const lossless = ['wav', 'flac'].includes(state.selectedAudioFormat);
  $('bitrateSection').classList.toggle('hidden', lossless);
}

function syncGifChoiceVisuals() {
  document.querySelectorAll('#gifFormatGrid .pill-choice').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.gifFormat === state.selectedGifFormat);
  });
  document.querySelectorAll('#gifPresetGrid .pill-choice').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.gifPreset === state.selectedGifPreset);
  });

  const isAudioSticker = state.selectedGifFormat === 'sticker_audio';
  const isWebp = state.selectedGifFormat === 'webp';
  if ($('gifQualitySection')) {
    $('gifQualitySection').classList.toggle('hidden', isAudioSticker);
  }
  if ($('gifTipLine')) {
    if (isAudioSticker) {
      $('gifTipLine').innerHTML =
        'Gera um clipe <b>.MP4 (512px • H.264 + AAC)</b> pronto para o criador do WhatsApp: abra <b>Figurinhas → Criar figurinha</b>, escolha este clipe e toque no <b>ícone de som</b>.';
    } else if (isWebp) {
      $('gifTipLine').textContent =
        'Figurinha animada .WEBP (512px) otimizada via libwebp_anim — super leve, sem áudio.';
    } else {
      $('gifTipLine').textContent =
        'Paleta otimizada em 2 passagens (FFmpeg) — cores vivas e arquivo leve para arrastar direto na conversa do WhatsApp.';
    }
  }
}

function getGifPresetMeta(preset) {
  if (preset === 'light') return { width: 360, fps: 12, label: '360px • 12fps' };
  if (preset === 'high') return { width: 640, fps: 20, label: '640px • 20fps' };
  return { width: 480, fps: 15, label: '480px • 15fps' };
}

function updateDownloadCtaLabel() {
  const labelEl = $('startDownloadLabel');
  if (!state.media) return;

  const isPlaylist = state.media.isPlaylist;
  const countPrefix = isPlaylist ? ` (${state.media.entryCount} itens)` : '';

  if (state.selectedMode === 'audio') {
    const fmt = state.selectedAudioFormat.toUpperCase();
    const q = ['wav', 'flac'].includes(state.selectedAudioFormat) ? 'Sem perda' : `${state.selectedAudioQuality} kbps`;
    labelEl.textContent = `Baixar Áudio ${fmt} • ${q}${countPrefix}`;
  } else if (state.selectedMode === 'gif') {
    const isWebp = state.selectedGifFormat === 'webp';
    const isAudioSticker = state.selectedGifFormat === 'sticker_audio';
    const meta = getGifPresetMeta(state.selectedGifPreset);
    labelEl.textContent = isAudioSticker
      ? `Criar Figurinha c/ Áudio (MP4 • 512px)${countPrefix}`
      : isWebp
        ? `Criar Figurinha Animada (.WEBP)${countPrefix}`
        : `Criar GIF WhatsApp • ${meta.label}${countPrefix}`;
  } else {
    const resStr = state.selectedResolution === 'best' ? 'Melhor Qualidade' : `${state.selectedResolution}p`;
    const wmNote =
      state.media.platform?.id === 'tiktok' && $('optRemoveWatermark').checked
        ? ' • Sem marca'
        : '';
    labelEl.textContent = `Baixar Vídeo ${resStr}${wmNote}${countPrefix}`;
  }
}

async function startConfiguredDownload() {
  if (!state.media) return;

  const isGif = state.selectedMode === 'gif';
  const gifMeta = getGifPresetMeta(state.selectedGifPreset);

  const payload = {
    url: state.media.url,
    platform: state.media.platform,
    title: state.media.title,
    uploader: state.media.uploader,
    thumbnail: state.media.thumbnail,
    duration: state.media.duration,
    orientation: state.media.orientation,
    isPlaylist: state.media.isPlaylist,
    mode: state.selectedMode,
    resolution: isGif ? '720' : state.selectedResolution,
    audioFormat: state.selectedAudioFormat,
    audioQuality: state.selectedAudioQuality,
    gifFormat: state.selectedGifFormat,
    gifFps: gifMeta.fps,
    gifWidth: ['webp', 'sticker_audio'].includes(state.selectedGifFormat) ? 512 : gifMeta.width,
    compatibilityMp4: $('optCompatMp4').checked,
    removeWatermark: $('optRemoveWatermark').checked,
    embedThumbnail:
      state.selectedMode === 'audio' ? $('optEmbedThumbAudio').checked : $('optEmbedMetaVideo').checked,
    embedMetadata:
      state.selectedMode === 'audio' ? $('optEmbedMetaAudio').checked : $('optEmbedMetaVideo').checked,
    embedSubtitles: $('optEmbedSubs').checked,
    trimStart: isGif ? $('gifStartInput').value.trim() : $('trimStartInput').value.trim(),
    trimEnd: isGif ? $('gifEndInput').value.trim() : $('trimEndInput').value.trim()
  };

  $('startDownloadBtn').disabled = true;
  try {
    const { ok, data } = await apiFetch('/api/downloads', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (!ok || !data.ok) {
      throw new Error(data.error || 'Falha ao iniciar download.');
    }
    showToast('Adicionado à fila de downloads!', 'success');
    switchWorkspaceTab('queue');
    $('queuePane').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    $('startDownloadBtn').disabled = false;
  }
}

async function startBatchDownload() {
  const lines = $('batchTextarea')
    .value.split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    showToast('Cole pelo menos um link no campo de lote.', 'error');
    return;
  }

  const mode = $('batchModeSelect').value;
  const resolution = $('batchResSelect').value;

  $('startBatchBtn').disabled = true;
  try {
    const { ok, data } = await apiFetch('/api/downloads', {
      method: 'POST',
      body: JSON.stringify({
        urls: lines,
        mode,
        resolution,
        audioFormat: 'mp3',
        audioQuality: '320'
      })
    });
    if (!ok || !data.ok) throw new Error(data.error || 'Erro ao enfileirar lote.');

    const added = data.jobs?.length || 0;
    const failed = data.errors?.length || 0;
    showToast(
      failed > 0
        ? `${added} link(s) na fila (${failed} link(s) inválido(s) ignorado(s)).`
        : `${added} download(s) adicionados à fila!`,
      'success'
    );
    $('batchTextarea').value = '';
    $('batchPanel').classList.add('hidden');
    switchWorkspaceTab('queue');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    $('startBatchBtn').disabled = false;
  }
}

// ============================================================
// Renderização da Fila e Histórico
// ============================================================

function switchWorkspaceTab(tab) {
  state.activeWorkspaceTab = tab;
  $('tabQueueBtn').classList.toggle('active', tab === 'queue');
  $('tabHistoryBtn').classList.toggle('active', tab === 'history');
  $('queuePane').classList.toggle('hidden', tab !== 'queue');
  $('historyPane').classList.toggle('hidden', tab !== 'history');
  $('historySearchWrap').classList.toggle('hidden', tab !== 'history');
  updateWorkspaceToolButtons();
}

function updateWorkspaceToolButtons() {
  const hasFinishedQueue = state.jobs.some((j) => ['completed', 'error', 'cancelled'].includes(j.status));
  $('clearQueueBtn').classList.toggle(
    'hidden',
    !(state.activeWorkspaceTab === 'queue' && hasFinishedQueue)
  );
  $('clearHistoryBtn').classList.toggle(
    'hidden',
    !(state.activeWorkspaceTab === 'history' && state.history.length > 0)
  );
}

function renderQueue() {
  const list = $('queueList');
  const empty = $('queueEmptyState');
  const activeCount = state.jobs.filter((j) => ['queued', 'downloading', 'processing'].includes(j.status)).length;
  $('queueCountBadge').textContent = String(activeCount > 0 ? activeCount : state.jobs.length);
  updateWorkspaceToolButtons();

  if (state.jobs.length === 0) {
    list.innerHTML = '';
    empty.classList.remove('hidden');
    return;
  }

  empty.classList.add('hidden');
  list.innerHTML = state.jobs.map(renderJobCardHtml).join('');
}

function renderJobCardHtml(job) {
  const isAudio = job.mode === 'audio';
  const isGif = job.mode === 'gif';
  const isAudioSticker = isGif && job.gifFormat === 'sticker_audio';
  const formatBadge = isAudio
    ? `${(job.audioFormat || 'mp3').toUpperCase()} ${['wav', 'flac'].includes(job.audioFormat) ? '' : `${job.audioQuality}k`}`.trim()
    : isAudioSticker
      ? 'FIGURINHA + ÁUDIO'
      : isGif
        ? `${(job.gifFormat || 'gif').toUpperCase()} ${job.gifWidth || 480}px`
        : `${job.resolution === 'best' ? 'MAX' : `${job.resolution}p`} MP4`;

  const wmBadge =
    !isAudio && !isGif && job.platform?.id === 'tiktok' && job.removeWatermark
      ? `<span class="dl-pill pill-ok">Sem marca</span>`
      : '';

  const pct = Number(job.progress || 0);
  const progressClass =
    job.status === 'completed'
      ? 'done'
      : job.status === 'error'
        ? 'error'
        : job.status === 'processing'
          ? 'processing'
          : '';

  const metricsRight = [];
  if (job.status === 'downloading') {
    metricsRight.push(`${pct.toFixed(1)}%`);
    if (job.speed > 0) metricsRight.push(formatSpeed(job.speed));
    if (job.totalBytes > 0) {
      metricsRight.push(`${formatBytes(job.downloadedBytes)} / ${formatBytes(job.totalBytes)}`);
    }
    if (job.eta > 0) metricsRight.push(`ETA ${formatDuration(job.eta)}`);
  } else if (job.status === 'completed') {
    if (job.fileSize) metricsRight.push(formatBytes(job.fileSize));
    metricsRight.push('100%');
  } else if (job.status === 'processing') {
    metricsRight.push('FFmpeg');
  }

  const thumbHtml = job.thumbnail
    ? `<img src="${escapeHtml(thumbProxyUrl(job.thumbnail))}" alt="" loading="lazy" onerror="this.style.display='none'" />`
    : `<div class="dl-thumb-placeholder">▶</div>`;

  let actionsHtml = '';
  if (['queued', 'downloading', 'processing'].includes(job.status)) {
    actionsHtml = `
      <button type="button" class="dl-action-btn danger" data-action="cancel" data-id="${escapeHtml(job.id)}">
        Cancelar
      </button>
    `;
  } else if (job.status === 'completed') {
    const playLabel = isAudio ? 'Ouvir' : isAudioSticker ? 'Assistir' : isGif ? 'Ver GIF' : 'Assistir';
    actionsHtml = `
      <button type="button" class="dl-action-btn primary" data-action="play-media" data-path="${escapeHtml(job.filePath || '')}" data-title="${escapeHtml(job.title)}" data-mode="${escapeHtml(job.mode)}" data-thumb="${escapeHtml(job.thumbnail || '')}">
        ▶ ${playLabel}
      </button>
      <button type="button" class="dl-action-btn" data-action="open-folder" data-path="${escapeHtml(job.filePath || job.outputDir)}">
        Pasta
      </button>
      <button type="button" class="dl-action-btn" data-action="remove-job" data-id="${escapeHtml(job.id)}" title="Remover da fila">
        ×
      </button>
    `;
  } else {
    const sugBtn =
      job.error?.suggestion === 'open_cookies'
        ? `<button type="button" class="dl-action-btn" data-action="open-cookies">Cookies</button>`
        : job.error?.suggestion === 'update_engine'
          ? `<button type="button" class="dl-action-btn" data-action="open-engine">Atualizar</button>`
          : '';
    actionsHtml = `
      ${sugBtn}
      <button type="button" class="dl-action-btn" data-action="retry" data-id="${escapeHtml(job.id)}">
        Tentar de novo
      </button>
      <button type="button" class="dl-action-btn" data-action="remove-job" data-id="${escapeHtml(job.id)}" title="Remover">
        ×
      </button>
    `;
  }

  const errorLine =
    job.status === 'error' && job.error?.message
      ? `<div class="dl-error-msg">${escapeHtml(job.error.message)}</div>`
      : '';

  return `
    <article class="dl-card status-${escapeHtml(job.status)}">
      <div class="dl-thumb">${thumbHtml}</div>
      <div class="dl-info">
        <div class="dl-top-row">
          <span class="dl-title" title="${escapeHtml(job.title)}">${escapeHtml(job.title)}</span>
        </div>
        <div class="dl-badges">
          <span class="dl-pill">${escapeHtml(job.platform?.name || 'Web')}</span>
          <span class="dl-pill ${isAudio ? 'pill-audio' : isGif ? 'pill-gif' : 'pill-video'}">${escapeHtml(formatBadge)}</span>
          ${wmBadge}
        </div>
        <div class="progress-wrap">
          <div class="progress-track">
            <div class="progress-fill ${progressClass}" style="width: ${Math.max(job.status === 'queued' ? 4 : pct, job.status === 'processing' ? 99 : 0)}%"></div>
          </div>
        </div>
        <div class="dl-metrics">
          <span>${escapeHtml(job.stage || '')}</span>
          <span class="mono">${escapeHtml(metricsRight.join(' • '))}</span>
        </div>
        ${errorLine}
      </div>
      <div class="dl-actions">${actionsHtml}</div>
    </article>
  `;
}

function renderHistory() {
  const list = $('historyList');
  const empty = $('historyEmptyState');
  $('historyCountBadge').textContent = String(state.history.length);
  updateWorkspaceToolButtons();

  const q = state.historyFilter.trim().toLowerCase();
  const filtered = q
    ? state.history.filter(
        (h) =>
          (h.title || '').toLowerCase().includes(q) ||
          (h.uploader || '').toLowerCase().includes(q) ||
          (h.platform?.name || '').toLowerCase().includes(q)
      )
    : state.history;

  if (filtered.length === 0) {
    list.innerHTML = '';
    empty.classList.remove('hidden');
    return;
  }

  empty.classList.add('hidden');
  list.innerHTML = filtered
    .map((item) => {
      const isAudio = item.mode === 'audio';
      const isAudioSticker = item.mode === 'gif' && item.gifFormat === 'sticker_audio';
      const isGif = item.mode === 'gif' || /\.(gif|webp)$/i.test(item.filePath || '');
      const badge = isAudio
        ? `${(item.audioFormat || 'mp3').toUpperCase()} ${item.audioQuality || '320'}k`
        : isAudioSticker
          ? 'FIGURINHA + ÁUDIO'
          : isGif
            ? `${(item.gifFormat || (item.filePath?.endsWith('.webp') ? 'webp' : 'gif')).toUpperCase()} WhatsApp`
            : `${item.resolution === 'best' ? 'MAX' : `${item.resolution}p`} MP4`;
      const thumbHtml = item.thumbnail
        ? `<img src="${escapeHtml(thumbProxyUrl(item.thumbnail))}" alt="" loading="lazy" onerror="this.style.display='none'" />`
        : `<div class="dl-thumb-placeholder">▶</div>`;

      const metaBits = [
        item.uploader,
        item.fileSize ? formatBytes(item.fileSize) : '',
        formatDateShort(item.completedAt)
      ].filter(Boolean);

      return `
        <article class="dl-card">
          <div class="dl-thumb">${thumbHtml}</div>
          <div class="dl-info">
            <div class="dl-top-row">
              <span class="dl-title" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</span>
            </div>
            <div class="dl-badges">
              <span class="dl-pill">${escapeHtml(item.platform?.name || 'Web')}</span>
              <span class="dl-pill ${isAudio ? 'pill-audio' : isGif ? 'pill-gif' : 'pill-video'}">${escapeHtml(badge)}</span>
            </div>
            <div class="dl-metrics">
              <span>${escapeHtml(metaBits.join(' • '))}</span>
            </div>
          </div>
          <div class="dl-actions">
            <button type="button" class="dl-action-btn primary" data-action="play-media" data-path="${escapeHtml(item.filePath || '')}" data-title="${escapeHtml(item.title)}" data-mode="${escapeHtml(item.mode)}" data-thumb="${escapeHtml(item.thumbnail || '')}">
              ▶ ${isAudio ? 'Ouvir' : isAudioSticker ? 'Assistir' : isGif ? 'Ver GIF' : 'Assistir'}
            </button>
            <button type="button" class="dl-action-btn" data-action="open-folder" data-path="${escapeHtml(item.filePath || item.outputDir)}">
              Pasta
            </button>
            <button type="button" class="dl-action-btn" data-action="redownload" data-url="${escapeHtml(item.url)}">
              Reanalisar
            </button>
            <button type="button" class="dl-action-btn danger" data-action="delete-history" data-id="${escapeHtml(item.id)}" title="Remover do histórico">
              ×
            </button>
          </div>
        </article>
      `;
    })
    .join('');
}

// Delegação de eventos para Queue e History
async function handleListAction(e) {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;

  const { action, id, path: targetPath, url, title, mode, thumb } = btn.dataset;

  try {
    if (action === 'cancel') {
      await apiFetch(`/api/downloads/${id}/cancel`, { method: 'POST' });
      showToast('Download cancelado.', 'info');
    } else if (action === 'retry') {
      await apiFetch(`/api/downloads/${id}/retry`, { method: 'POST' });
      showToast('Download recolocado na fila.', 'info');
    } else if (action === 'remove-job') {
      await apiFetch(`/api/downloads/${id}`, { method: 'DELETE' });
    } else if (action === 'delete-history') {
      await apiFetch(`/api/history/${id}`, { method: 'DELETE' });
    } else if (action === 'play-media') {
      if (!targetPath) return showToast('Arquivo não disponível.', 'error');
      openPlayerModal({ filePath: targetPath, title, mode, thumbnail: thumb });
    } else if (action === 'open-folder') {
      const { ok, data } = await apiFetch('/api/open-folder', {
        method: 'POST',
        body: JSON.stringify({ path: targetPath })
      });
      if (!ok) showToast(data.error || 'Pasta não encontrada.', 'error');
    } else if (action === 'open-file') {
      if (!targetPath) return showToast('Arquivo não disponível.', 'error');
      const { ok, data } = await apiFetch('/api/open-file', {
        method: 'POST',
        body: JSON.stringify({ path: targetPath })
      });
      if (!ok) showToast(data.error || 'Arquivo não encontrado no disco.', 'error');
    } else if (action === 'redownload' && url) {
      $('urlInput').value = url;
      syncUrlInputVisuals();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      analyzeUrl(url);
    } else if (action === 'open-cookies') {
      openSettingsModal('cookies');
    } else if (action === 'open-engine') {
      openSettingsModal('engine');
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// ============================================================
// Player Embutido (Vídeo e Áudio)
// ============================================================

let currentPlayerFilePath = '';

function openPlayerModal({ filePath, title, mode, thumbnail }) {
  currentPlayerFilePath = filePath;
  const mediaUrl = `/api/media?path=${encodeURIComponent(filePath)}`;
  const isAudioFile = mode === 'audio' || /\.(mp3|m4a|wav|flac|ogg)$/i.test(filePath);
  const isGifFile = /\.(gif|webp)$/i.test(filePath);

  $('playerModalTitle').textContent = title || 'Reproduzir mídia';
  $('playerFilePath').textContent = filePath;

  const videoEl = $('embeddedVideo');
  const gifEl = $('embeddedGif');
  const audioWrap = $('embeddedAudioWrap');
  const audioEl = $('embeddedAudio');
  const coverEl = $('embeddedAudioCover');
  const iconEl = $('embeddedAudioIcon');

  videoEl.pause();
  audioEl.pause();

  if (isGifFile) {
    videoEl.classList.add('hidden');
    videoEl.removeAttribute('src');
    audioWrap.classList.add('hidden');
    audioEl.removeAttribute('src');
    gifEl.src = mediaUrl;
    gifEl.classList.remove('hidden');
  } else if (isAudioFile) {
    videoEl.classList.add('hidden');
    videoEl.removeAttribute('src');
    gifEl.classList.add('hidden');
    gifEl.removeAttribute('src');
    audioWrap.classList.remove('hidden');

    if (thumbnail) {
      coverEl.src = thumbProxyUrl(thumbnail);
      coverEl.classList.remove('hidden');
      iconEl.classList.add('hidden');
    } else {
      coverEl.classList.add('hidden');
      iconEl.classList.remove('hidden');
    }

    audioEl.src = mediaUrl;
    audioEl.load();
    audioEl.play().catch(() => {});
  } else {
    audioWrap.classList.add('hidden');
    audioEl.removeAttribute('src');
    gifEl.classList.add('hidden');
    gifEl.removeAttribute('src');
    videoEl.classList.remove('hidden');
    videoEl.src = mediaUrl;
    videoEl.load();
    videoEl.play().catch(() => {});
  }

  $('playerModal').classList.remove('hidden');
}

function closePlayerModal() {
  const videoEl = $('embeddedVideo');
  const gifEl = $('embeddedGif');
  const audioEl = $('embeddedAudio');
  videoEl.pause();
  videoEl.removeAttribute('src');
  videoEl.load();
  gifEl.classList.add('hidden');
  gifEl.removeAttribute('src');
  audioEl.pause();
  audioEl.removeAttribute('src');
  audioEl.load();
  currentPlayerFilePath = '';
  $('playerModal').classList.add('hidden');
}

// ============================================================
// Modal de Configurações, Cookies & Motor
// ============================================================

function openSettingsModal(tab = 'general') {
  if (state.settings) {
    $('setDownloadDir').value = state.settings.downloadDir;
    $('setDefaultRes').value = state.settings.defaultResolution || '1080';
    $('setAudioQuality').value = state.settings.audioQuality || '320';
    $('setConcurrent').value = String(state.settings.concurrentDownloads || 2);
    $('setCompatMp4').checked = Boolean(state.settings.compatibilityMp4);
    $('setRemoveWatermark').checked = Boolean(state.settings.removeWatermark);
    $('setCookieSource').value = state.settings.cookieSource || 'none';
  }
  renderCookiesBox();
  renderEngineStatus();
  switchSettingsTab(tab);
  $('settingsModal').classList.remove('hidden');
}

function closeSettingsModal() {
  $('settingsModal').classList.add('hidden');
}

function switchSettingsTab(tab) {
  state.activeSettingsTab = tab;
  document.querySelectorAll('.modal-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.settingsTab === tab);
  });
  $('settingsTabGeneral').classList.toggle('hidden', tab !== 'general');
  $('settingsTabCookies').classList.toggle('hidden', tab !== 'cookies');
  $('settingsTabEngine').classList.toggle('hidden', tab !== 'engine');
}

function renderCookiesBox() {
  const info = state.cookiesInfo;
  const loaded = Boolean(info?.exists);
  $('cookiesEmptyBox').classList.toggle('hidden', loaded);
  $('cookiesLoadedBox').classList.toggle('hidden', !loaded);

  if (loaded) {
    $('cookiesMetaText').textContent = `${formatBytes(info.size)} • ${formatDateShort(info.updatedAt)}`;
    const domainsEl = $('cookiesDomainsList');
    const domains = info.domains || [];
    domainsEl.innerHTML =
      domains.length > 0
        ? domains.map((d) => `<span class="dl-pill pill-ok">${escapeHtml(d)} ✓</span>`).join('')
        : '<span class="dl-pill">Cookies importados</span>';
  }
}

async function saveSettingsFromModal() {
  const payload = {
    downloadDir: $('setDownloadDir').value,
    defaultResolution: $('setDefaultRes').value,
    audioQuality: $('setAudioQuality').value,
    concurrentDownloads: Number($('setConcurrent').value),
    compatibilityMp4: $('setCompatMp4').checked,
    removeWatermark: $('setRemoveWatermark').checked,
    cookieSource: $('setCookieSource').value
  };

  try {
    const { ok, data } = await apiFetch('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload)
    });
    if (!ok || !data.ok) throw new Error(data.error || 'Erro ao salvar.');
    state.settings = data.settings;
    state.cookiesInfo = data.cookiesInfo;
    renderFolderChips();
    closeSettingsModal();
    showToast('Configurações salvas!', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function pickFolder(autoSave = false) {
  try {
    const { ok, data } = await apiFetch('/api/pick-folder', { method: 'POST' });
    if (!ok || !data.ok) throw new Error(data.error || 'Não foi possível abrir o seletor.');
    if (!data.path) return;

    $('setDownloadDir').value = data.path;
    if (autoSave) {
      const saved = await apiFetch('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ downloadDir: data.path })
      });
      if (saved.ok && saved.data.ok) {
        state.settings = saved.data.settings;
        renderFolderChips();
        showToast('Pasta de destino atualizada!', 'success');
      }
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function uploadCookiesFile(file) {
  if (!file) return;
  try {
    const content = await file.text();
    const { ok, data } = await apiFetch('/api/cookies', {
      method: 'POST',
      body: JSON.stringify({ content })
    });
    if (!ok || !data.ok) throw new Error(data.error || 'Arquivo inválido.');
    state.settings = data.settings;
    state.cookiesInfo = data.cookiesInfo;
    $('setCookieSource').value = state.settings.cookieSource;
    renderCookiesBox();
    showToast('cookies.txt importado e ativado!', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function deleteCookiesFile() {
  try {
    const { ok, data } = await apiFetch('/api/cookies', { method: 'DELETE' });
    if (!ok || !data.ok) throw new Error(data.error || 'Erro ao remover.');
    state.settings = data.settings;
    state.cookiesInfo = data.cookiesInfo;
    $('setCookieSource').value = state.settings.cookieSource;
    renderCookiesBox();
    showToast('Arquivo cookies.txt removido.', 'info');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function checkEngineUpdateInteractive() {
  const btn = $('checkUpdateBtn');
  btn.disabled = true;
  btn.textContent = 'Verificando...';
  try {
    const { data } = await apiFetch('/api/engine/check-update');
    if (data.error) {
      $('engineUpdateStatusMsg').textContent = data.error;
    } else if (data.hasUpdate) {
      $('engineUpdateStatusMsg').textContent = `Nova versão disponível: yt-dlp ${data.latest} (sua versão: ${data.current}). Clique em "Atualizar yt-dlp agora".`;
      $('settingsUpdateDot').classList.remove('hidden');
    } else {
      $('engineUpdateStatusMsg').textContent = `Tudo atualizado! Você já está na versão mais recente (yt-dlp ${data.current || data.latest}).`;
      $('settingsUpdateDot').classList.add('hidden');
    }
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Verificar versão mais recente';
  }
}

async function runEngineUpdateInteractive() {
  const btn = $('runUpdateBtn');
  btn.disabled = true;
  btn.textContent = 'Atualizando...';
  $('engineUpdateProgressWrap').classList.remove('hidden');
  $('engineUpdateBar').style.width = '5%';
  $('engineUpdatePct').textContent = '5%';

  try {
    const { ok, data } = await apiFetch('/api/engine/update', { method: 'POST' });
    if (!ok || !data.ok) throw new Error(data.error || 'Falha na atualização.');
    state.engine = data.engine;
    renderEngineStatus();
    $('settingsUpdateDot').classList.add('hidden');
    showToast(`yt-dlp atualizado para ${data.version}!`, 'success');
  } catch (err) {
    showToast(err.message, 'error', 5000);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Atualizar yt-dlp agora';
  }
}

// ============================================================
// Event Listeners
// ============================================================

function bindEvents() {
  // URL input & analyze
  $('urlInput').addEventListener('input', syncUrlInputVisuals);
  $('urlInput').addEventListener('paste', () => {
    setTimeout(() => {
      syncUrlInputVisuals();
      const val = $('urlInput').value.trim();
      if (/^https?:\/\//i.test(val) && !state.analyzing) {
        analyzeUrl(val);
      }
    }, 30);
  });

  $('clearUrlBtn').addEventListener('click', () => {
    $('urlInput').value = '';
    syncUrlInputVisuals();
    $('urlInput').focus();
  });

  $('pasteBtn').addEventListener('click', async () => {
    try {
      const clip = (await navigator.clipboard.readText()).trim();
      if (!clip) return showToast('Área de transferência vazia.', 'info');
      $('urlInput').value = clip;
      syncUrlInputVisuals();
      analyzeUrl(clip);
    } catch {
      $('urlInput').focus();
      showToast('Use Ctrl+V no campo para colar o link.', 'info');
    }
  });

  $('analyzeForm').addEventListener('submit', (e) => {
    e.preventDefault();
    analyzeUrl();
  });

  // Lote (múltiplos links)
  $('toggleBatchBtn').addEventListener('click', () => {
    $('batchPanel').classList.toggle('hidden');
    if (!$('batchPanel').classList.contains('hidden')) {
      $('batchTextarea').focus();
    }
  });
  $('closeBatchBtn').addEventListener('click', () => $('batchPanel').classList.add('hidden'));
  $('batchModeSelect').addEventListener('change', (e) => {
    $('batchResSelect').classList.toggle('hidden', e.target.value === 'audio');
  });
  $('startBatchBtn').addEventListener('click', startBatchDownload);

  // Erro da análise
  $('closeErrorBannerBtn').addEventListener('click', hideAnalyzeError);
  $('errorRetryAnalyzeBtn').addEventListener('click', () => analyzeUrl(state.lastAnalyzeUrl));
  $('errorOpenCookiesBtn').addEventListener('click', () => openSettingsModal('cookies'));
  $('errorUpdateEngineBtn').addEventListener('click', () => openSettingsModal('engine'));

  // Preview Studio
  $('modeVideoBtn').addEventListener('click', () => setMode('video'));
  $('modeAudioBtn').addEventListener('click', () => setMode('audio'));
  $('modeGifBtn').addEventListener('click', () => setMode('gif'));
  $('optRemoveWatermark').addEventListener('change', updateDownloadCtaLabel);

  document.querySelectorAll('#gifFormatGrid .pill-choice').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedGifFormat = btn.dataset.gifFormat;
      // Para Figurinha com Áudio, WhatsApp limita vídeos com som a ~5 segundos
      if (state.selectedGifFormat === 'sticker_audio') {
        const startSec = parseTimecodeSec($('gifStartInput').value);
        const endSec = parseTimecodeSec($('gifEndInput').value);
        if (endSec - startSec > 5 || endSec <= startSec) {
          applyQuickGifDuration('5');
        }
      }
      syncGifChoiceVisuals();
      updateDownloadCtaLabel();
    });
  });

  document.querySelectorAll('#gifPresetGrid .pill-choice').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedGifPreset = btn.dataset.gifPreset;
      syncGifChoiceVisuals();
      updateDownloadCtaLabel();
    });
  });

  document.querySelectorAll('.quick-chip[data-gif-dur]').forEach((btn) => {
    btn.addEventListener('click', () => applyQuickGifDuration(btn.dataset.gifDur));
  });

  $('gifStartInput').addEventListener('input', () => setActiveQuickGifDur(''));
  $('gifEndInput').addEventListener('input', () => setActiveQuickGifDur(''));

  document.querySelectorAll('#audioFormatGrid .pill-choice').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedAudioFormat = btn.dataset.audioFormat;
      syncAudioChoiceVisuals();
      updateDownloadCtaLabel();
    });
  });

  document.querySelectorAll('#audioBitrateGrid .pill-choice').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedAudioQuality = btn.dataset.audioQuality;
      syncAudioChoiceVisuals();
      updateDownloadCtaLabel();
    });
  });

  $('playlistSwitchBtn').addEventListener('click', () => {
    analyzeUrl(state.lastAnalyzeUrl, { includePlaylist: true });
  });

  $('clearTrimBtn').addEventListener('click', () => {
    $('trimStartInput').value = '';
    $('trimEndInput').value = '';
  });

  $('startDownloadBtn').addEventListener('click', startConfiguredDownload);
  $('dismissPreviewBtn').addEventListener('click', () => {
    state.media = null;
    $('mediaStudio').classList.add('hidden');
    syncUrlInputVisuals();
  });

  // Workspace tabs & actions
  $('tabQueueBtn').addEventListener('click', () => switchWorkspaceTab('queue'));
  $('tabHistoryBtn').addEventListener('click', () => switchWorkspaceTab('history'));
  $('historySearchInput').addEventListener('input', (e) => {
    state.historyFilter = e.target.value;
    renderHistory();
  });

  $('clearQueueBtn').addEventListener('click', async () => {
    await apiFetch('/api/downloads/clear', { method: 'POST' });
  });
  $('clearHistoryBtn').addEventListener('click', async () => {
    await apiFetch('/api/history', { method: 'DELETE' });
    showToast('Histórico limpo.', 'info');
  });

  $('queueList').addEventListener('click', handleListAction);
  $('historyList').addEventListener('click', handleListAction);

  // Topbar & Folder
  $('openDownloadsDirBtn').addEventListener('click', async () => {
    await apiFetch('/api/open-folder', { method: 'POST', body: JSON.stringify({}) });
  });
  $('heroFolderChip').addEventListener('click', () => pickFolder(true));

  $('themeToggleBtn').addEventListener('click', async () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    if (state.settings) {
      state.settings.theme = next;
      await apiFetch('/api/settings', { method: 'PUT', body: JSON.stringify({ theme: next }) });
    }
  });

  $('enginePillBtn').addEventListener('click', () => openSettingsModal('engine'));
  $('openSettingsBtn').addEventListener('click', () => openSettingsModal('general'));

  // Modal de Configurações
  $('closeSettingsBtn').addEventListener('click', closeSettingsModal);
  $('cancelSettingsBtn').addEventListener('click', closeSettingsModal);
  $('saveSettingsBtn').addEventListener('click', saveSettingsFromModal);
  $('settingsModal').addEventListener('click', (e) => {
    if (e.target === $('settingsModal')) closeSettingsModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('playerModal').classList.contains('hidden')) closePlayerModal();
      if (!$('settingsModal').classList.contains('hidden')) closeSettingsModal();
    }
  });

  // Modal de Player Embutido
  $('closePlayerBtn').addEventListener('click', closePlayerModal);
  $('playerCloseFooterBtn').addEventListener('click', closePlayerModal);
  $('playerModal').addEventListener('click', (e) => {
    if (e.target === $('playerModal')) closePlayerModal();
  });
  $('playerShowFolderBtn').addEventListener('click', async () => {
    if (!currentPlayerFilePath) return;
    const { ok, data } = await apiFetch('/api/open-folder', {
      method: 'POST',
      body: JSON.stringify({ path: currentPlayerFilePath })
    });
    if (!ok) showToast(data.error || 'Pasta não encontrada.', 'error');
  });
  $('playerOpenExternalBtn').addEventListener('click', async () => {
    if (!currentPlayerFilePath) return;
    $('embeddedVideo').pause();
    $('embeddedAudio').pause();
    const { ok, data } = await apiFetch('/api/open-file', {
      method: 'POST',
      body: JSON.stringify({ path: currentPlayerFilePath })
    });
    if (!ok) showToast(data.error || 'Arquivo não encontrado.', 'error');
  });
  $('playerCopyPathBtn').addEventListener('click', async () => {
    if (!currentPlayerFilePath) return;
    try {
      await navigator.clipboard.writeText(currentPlayerFilePath);
      showToast('Caminho copiado!', 'success');
    } catch {
      showToast(currentPlayerFilePath, 'info', 6000);
    }
  });

  document.querySelectorAll('.modal-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchSettingsTab(btn.dataset.settingsTab));
  });

  $('pickFolderBtn').addEventListener('click', () => pickFolder(false));

  // Upload de Cookies (clique + drag & drop)
  const triggerFilePick = () => $('cookiesFileInput').click();
  $('chooseCookiesFileBtn').addEventListener('click', triggerFilePick);
  $('replaceCookiesBtn').addEventListener('click', triggerFilePick);
  $('deleteCookiesBtn').addEventListener('click', deleteCookiesFile);
  $('cookiesFileInput').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) uploadCookiesFile(file);
    e.target.value = '';
  });

  const dz = $('cookiesDropzone');
  dz.addEventListener('dragover', (e) => {
    e.preventDefault();
    dz.classList.add('drag-over');
  });
  dz.addEventListener('dragleave', () => dz.classList.remove('drag-over'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('drag-over');
    const file = e.dataTransfer?.files?.[0];
    if (file) uploadCookiesFile(file);
  });

  // Atualizador do motor
  $('checkUpdateBtn').addEventListener('click', checkEngineUpdateInteractive);
  $('runUpdateBtn').addEventListener('click', runEngineUpdateInteractive);
}

bindEvents();
bootstrap();
