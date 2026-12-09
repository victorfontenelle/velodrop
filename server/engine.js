import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { COOKIES_PATH, getFfmpegDir, getYtDlpPath, hasCookiesFile } from './config.js';
import { classifyError } from './errors.js';

export const PLATFORM_META = {
  youtube: { id: 'youtube', name: 'YouTube', color: '#ef4444', supportsWatermarkRemoval: false },
  instagram: { id: 'instagram', name: 'Instagram', color: '#ec4899', supportsWatermarkRemoval: false },
  tiktok: { id: 'tiktok', name: 'TikTok', color: '#06b6d4', supportsWatermarkRemoval: true },
  twitter: { id: 'twitter', name: 'X / Twitter', color: '#38bdf8', supportsWatermarkRemoval: false },
  reddit: { id: 'reddit', name: 'Reddit', color: '#f97316', supportsWatermarkRemoval: false },
  twitch: { id: 'twitch', name: 'Twitch', color: '#a855f7', supportsWatermarkRemoval: false },
  facebook: { id: 'facebook', name: 'Facebook', color: '#3b82f6', supportsWatermarkRemoval: false },
  pinterest: { id: 'pinterest', name: 'Pinterest', color: '#e11d48', supportsWatermarkRemoval: false },
  vimeo: { id: 'vimeo', name: 'Vimeo', color: '#0ea5e9', supportsWatermarkRemoval: false },
  soundcloud: { id: 'soundcloud', name: 'SoundCloud', color: '#ff5500', supportsWatermarkRemoval: false },
  other: { id: 'other', name: 'Web', color: '#6366f1', supportsWatermarkRemoval: false }
};

export function normalizeUrl(raw) {
  let trimmed = String(raw || '').trim();
  if (!trimmed) throw new Error('Cole um link válido para começar.');
  if (!/^https?:\/\//i.test(trimmed)) {
    if (/^[a-z0-9.-]+\.[a-z]{2,}/i.test(trimmed)) {
      trimmed = `https://${trimmed}`;
    } else {
      throw new Error('O texto informado não parece ser uma URL válida.');
    }
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('URL inválida. Verifique se o link foi copiado por completo.');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Apenas links HTTP e HTTPS são suportados.');
  }
  return parsed.toString();
}

export function detectPlatform(urlStr) {
  try {
    const host = new URL(urlStr).hostname.replace(/^www\./i, '').toLowerCase();
    if (host === 'youtu.be' || host.endsWith('youtube.com') || host.endsWith('youtube-nocookie.com')) {
      return PLATFORM_META.youtube;
    }
    if (host.endsWith('instagram.com') || host === 'instagr.am' || host.endsWith('ddinstagram.com')) {
      return PLATFORM_META.instagram;
    }
    if (host.endsWith('tiktok.com') || host === 'vm.tiktok.com' || host === 'vt.tiktok.com') {
      return PLATFORM_META.tiktok;
    }
    if (host === 'x.com' || host.endsWith('.x.com') || host.endsWith('twitter.com')) {
      return PLATFORM_META.twitter;
    }
    if (host.endsWith('reddit.com') || host === 'redd.it') {
      return PLATFORM_META.reddit;
    }
    if (host.endsWith('twitch.tv')) {
      return PLATFORM_META.twitch;
    }
    if (host.endsWith('facebook.com') || host === 'fb.watch') {
      return PLATFORM_META.facebook;
    }
    if (host.endsWith('pinterest.com') || host === 'pin.it') {
      return PLATFORM_META.pinterest;
    }
    if (host.endsWith('vimeo.com')) {
      return PLATFORM_META.vimeo;
    }
    if (host.endsWith('soundcloud.com')) {
      return PLATFORM_META.soundcloud;
    }
  } catch {
    // ignore
  }
  return PLATFORM_META.other;
}

export function getYtDlpSpawnEnv() {
  const env = { ...process.env, PYTHONUTF8: '1' };
  // No Electron empacotado, process.execPath é o próprio VeloDrop.exe.
  // Definir ELECTRON_RUN_AS_NODE=1 faz com que, ao ser invocado pelo yt-dlp como --js-runtimes node:...,
  // o executável rode puramente como runtime Node.js (sem abrir uma segunda janela do app).
  if (process.versions?.electron) {
    env.ELECTRON_RUN_AS_NODE = '1';
  }
  return env;
}

export function buildCommonArgs(settings, opts = {}) {
  const args = [
    '--ffmpeg-location',
    getFfmpegDir(),
    '--js-runtimes',
    `node:${process.execPath}`,
    '--remote-components',
    'ejs:github',
    '--no-warnings',
    '--no-color',
    '--encoding',
    'utf-8',
    '--retries',
    '8',
    '--fragment-retries',
    '8',
    '--file-access-retries',
    '5',
    '--retry-sleep',
    '2'
  ];

  if (!opts.skipCookies) {
    const source = opts.cookieSourceOverride ?? settings.cookieSource;
    if (source === 'file' && hasCookiesFile()) {
      args.push('--cookies', COOKIES_PATH);
    } else if (['firefox', 'edge', 'chrome', 'brave', 'opera'].includes(source)) {
      args.push('--cookies-from-browser', source);
    }
  }

  if (opts.youtubeFallbackClient) {
    args.push('--extractor-args', 'youtube:player_client=android_vr,web');
  }

  return args;
}

function runYtDlpJson(args, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    const ytdlpPath = getYtDlpPath();
    if (!fs.existsSync(ytdlpPath)) {
      return reject(new Error('Motor yt-dlp.exe não encontrado na pasta bin/.'));
    }

    const child = spawn(ytdlpPath, args, {
      windowsHide: true,
      env: getYtDlpSpawnEnv()
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          child.kill();
        } catch {
          // ignore
        }
        reject(new Error('Tempo limite esgotado ao analisar o link (45s).'));
      }
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0 && stdout.trim()) {
        try {
          const json = JSON.parse(stdout);
          return resolve(json);
        } catch (parseErr) {
          return reject(new Error(`Resposta inválida do analisador: ${parseErr.message}`));
        }
      }
      const err = new Error(stderr || stdout || `yt-dlp encerrou com código ${code}`);
      err.rawOutput = `${stderr}\n${stdout}`;
      reject(err);
    });
  });
}

function getResolutionBucket(shortSide) {
  if (!shortSide || shortSide <= 0) return null;
  if (shortSide >= 2000) return 2160;
  if (shortSide >= 1350) return 1440;
  if (shortSide >= 980) return 1080;
  if (shortSide >= 650) return 720;
  if (shortSide >= 430) return 480;
  if (shortSide >= 310) return 360;
  return 240;
}

function getResolutionLabel(bucket) {
  switch (bucket) {
    case 2160:
      return { tag: '4K', name: '2160p Ultra HD' };
    case 1440:
      return { tag: '2K', name: '1440p Quad HD' };
    case 1080:
      return { tag: 'FHD', name: '1080p Full HD' };
    case 720:
      return { tag: 'HD', name: '720p HD' };
    case 480:
      return { tag: 'SD', name: '480p Padrão' };
    case 360:
      return { tag: 'LEVE', name: '360p Leve' };
    default:
      return { tag: 'ECO', name: `${bucket}p Compacto` };
  }
}

function isWatermarkedFormat(f) {
  const sig = `${f.format_id || ''} ${f.format_note || ''} ${f.format || ''}`.toLowerCase();
  return sig.includes('watermark') || sig.includes('download_addr');
}

function summarizeFormats(info, platformId) {
  const rawFormats = Array.isArray(info.formats) ? info.formats : [];
  const duration = Number(info.duration || 0);

  // Estima tamanho do melhor áudio para somar aos vídeos DASH (vídeo sem áudio)
  const audioFormats = rawFormats.filter(
    (f) => f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none')
  );
  audioFormats.sort((a, b) => (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0));
  const bestAudio = audioFormats[0] || null;
  const bestAudioBytes =
    bestAudio?.filesize ||
    bestAudio?.filesize_approx ||
    (bestAudio?.abr && duration ? Math.round((bestAudio.abr * 1000 * duration) / 8) : 0);

  const videoFormats = rawFormats.filter((f) => {
    const hasVideo = f.vcodec && f.vcodec !== 'none';
    const hasDims = Number(f.height || 0) > 0 || Number(f.width || 0) > 0;
    return hasVideo && hasDims && f.ext !== 'mhtml';
  });

  // Detecta se há versão limpa sem marca d'água no TikTok
  const cleanTikTokVideos =
    platformId === 'tiktok' ? videoFormats.filter((f) => !isWatermarkedFormat(f)) : videoFormats;
  const watermarkFreeAvailable = platformId === 'tiktok' && cleanTikTokVideos.length > 0;
  const candidateVideos = watermarkFreeAvailable ? cleanTikTokVideos : videoFormats;

  // Determina orientação predominante (vertical para Reels/Shorts/TikTok)
  let verticalCount = 0;
  let landscapeCount = 0;
  for (const f of candidateVideos) {
    if (f.width && f.height) {
      if (f.height > f.width) verticalCount++;
      else landscapeCount++;
    }
  }
  const orientation =
    verticalCount > landscapeCount
      ? 'vertical'
      : info.height && info.width && info.height > info.width
        ? 'vertical'
        : 'landscape';

  // Agrupa melhor candidato por bucket de resolução
  const bucketMap = new Map();

  for (const f of candidateVideos) {
    const w = Number(f.width || 0);
    const h = Number(f.height || 0);
    const shortSide = w > 0 && h > 0 ? Math.min(w, h) : h || w;
    const bucket = getResolutionBucket(shortSide);
    if (!bucket) continue;

    const hasAudio = Boolean(f.acodec && f.acodec !== 'none');
    const videoBytes =
      f.filesize ||
      f.filesize_approx ||
      ((f.vbr || f.tbr) && duration ? Math.round(((f.vbr || f.tbr) * 1000 * duration) / 8) : 0);
    const estimatedBytes = videoBytes ? videoBytes + (hasAudio ? 0 : bestAudioBytes) : 0;

    const vcodec = String(f.vcodec || '');
    const isH264 = /^avc/i.test(vcodec) || /h264/i.test(vcodec);
    const fps = Math.round(Number(f.fps || 0));
    const score =
      (fps >= 50 ? 20 : 0) +
      (isH264 && bucket <= 1080 ? 15 : 0) +
      (f.ext === 'mp4' ? 8 : 0) +
      Number(f.tbr || f.vbr || 0) / 1000;

    const existing = bucketMap.get(bucket);
    if (!existing || score > existing._score) {
      const label = getResolutionLabel(bucket);
      bucketMap.set(bucket, {
        resolution: String(bucket),
        shortSide,
        width: w,
        height: h,
        tag: label.tag,
        label: label.name,
        fps: fps || null,
        ext: f.ext || 'mp4',
        vcodec: vcodec.split('.')[0] || 'auto',
        isH264,
        estimatedBytes: estimatedBytes || null,
        hasDirectAudio: hasAudio,
        _score: score
      });
    }
  }

  const resolutions = Array.from(bucketMap.values())
    .sort((a, b) => Number(b.resolution) - Number(a.resolution))
    .map(({ _score, ...rest }) => rest);

  // Fallback se plataforma não expôs resoluções detalhadas
  if (resolutions.length === 0) {
    resolutions.push(
      {
        resolution: 'best',
        shortSide: null,
        width: info.width || null,
        height: info.height || null,
        tag: 'MAX',
        label: 'Melhor disponível',
        fps: null,
        ext: 'mp4',
        vcodec: 'auto',
        isH264: true,
        estimatedBytes: null,
        hasDirectAudio: true
      }
    );
  }

  // Legendas disponíveis (prioriza português e inglês)
  const subtitles = Object.keys(info.subtitles || {});
  const autoCaptions = Object.keys(info.automatic_captions || {});
  const hasPortugueseSubs = [...subtitles, ...autoCaptions].some((k) => /^pt/i.test(k));
  const hasEnglishSubs = [...subtitles, ...autoCaptions].some((k) => /^en/i.test(k));

  return {
    orientation,
    watermarkFreeAvailable,
    resolutions,
    audioEstimateBytes: bestAudioBytes || (duration ? Math.round((256000 * duration) / 8) : null),
    subtitlesAvailable: subtitles.length > 0 || autoCaptions.length > 0,
    hasPortugueseSubs,
    hasEnglishSubs
  };
}

function pickBestThumbnail(info) {
  if (info.thumbnail) return info.thumbnail;
  if (Array.isArray(info.thumbnails) && info.thumbnails.length > 0) {
    const sorted = [...info.thumbnails]
      .filter((t) => t && t.url)
      .sort((a, b) => (b.width || 0) - (a.width || 0));
    if (sorted[0]) return sorted[0].url;
  }
  return null;
}

export async function analyzeMedia(rawUrl, settings, options = {}) {
  const url = normalizeUrl(rawUrl);
  const platform = detectPlatform(url);
  const parsedUrl = new URL(url);

  const isExplicitPlaylistUrl =
    platform.id === 'youtube' && parsedUrl.pathname.startsWith('/playlist');
  const hasPlaylistParam =
    platform.id === 'youtube' &&
    !isExplicitPlaylistUrl &&
    Boolean(parsedUrl.searchParams.get('list'));

  const includePlaylist = Boolean(options.includePlaylist) || isExplicitPlaylistUrl;

  const buildAnalyzeArgs = (extraOpts = {}) => {
    const args = buildCommonArgs(settings, extraOpts);
    args.push('--dump-single-json');
    if (includePlaylist) {
      args.push('--flat-playlist');
    } else if (hasPlaylistParam) {
      args.push('--no-playlist');
    }
    args.push(url);
    return args;
  };

  let info;
  let warning = null;

  try {
    info = await runYtDlpJson(buildAnalyzeArgs());
  } catch (firstErr) {
    const classified = classifyError(firstErr.rawOutput || firstErr.message, platform.id);

    // Recuperação automática #1: Cookies bloqueados pelo DPAPI do Chrome/Edge no Windows
    if (classified.canRetryWithoutBrowserCookies && settings.cookieSource !== 'none') {
      try {
        info = await runYtDlpJson(buildAnalyzeArgs({ skipCookies: true }));
        warning =
          'Os cookies do navegador estavam bloqueados pelo Windows; a análise foi feita sem login. Para links privados/Instagram, use cookies.txt ou Firefox em Configurações.';
      } catch (secondErr) {
        const c2 = classifyError(secondErr.rawOutput || secondErr.message, platform.id);
        const outErr = new Error(c2.message);
        outErr.details = c2;
        throw outErr;
      }
    }
    // Recuperação automática #2: Cliente alternativo do YouTube
    else if (classified.canRetryWithFallbackClient && platform.id === 'youtube') {
      try {
        info = await runYtDlpJson(buildAnalyzeArgs({ youtubeFallbackClient: true }));
        warning = 'Análise concluída via rota alternativa do YouTube.';
      } catch (secondErr) {
        const c2 = classifyError(secondErr.rawOutput || secondErr.message, platform.id);
        const outErr = new Error(c2.message);
        outErr.details = c2;
        throw outErr;
      }
    } else {
      const outErr = new Error(classified.message);
      outErr.details = classified;
      throw outErr;
    }
  }

  // Playlist ou Carrossel (ex.: playlist do YouTube ou carrossel multi-vídeo do Instagram)
  if (info._type === 'playlist' && Array.isArray(info.entries)) {
    const validEntries = info.entries.filter(Boolean);
    const isCarousel = platform.id === 'instagram' && validEntries.length <= 15;
    const firstEntry = validEntries[0] || {};
    const formatSummary = firstEntry.formats
      ? summarizeFormats(firstEntry, platform.id)
      : {
          orientation: 'landscape',
          watermarkFreeAvailable: platform.id === 'tiktok',
          resolutions: [
            { resolution: '2160', tag: '4K', label: '2160p Ultra HD' },
            { resolution: '1080', tag: 'FHD', label: '1080p Full HD' },
            { resolution: '720', tag: 'HD', label: '720p HD' },
            { resolution: '480', tag: 'SD', label: '480p Padrão' }
          ],
          audioEstimateBytes: null,
          subtitlesAvailable: false,
          hasPortugueseSubs: false,
          hasEnglishSubs: false
        };

    return {
      url,
      platform,
      isPlaylist: true,
      isCarousel,
      hasPlaylistParam,
      id: info.id || null,
      title: info.title || firstEntry.title || (isCarousel ? 'Carrossel do Instagram' : 'Playlist'),
      uploader: info.uploader || info.channel || firstEntry.uploader || platform.name,
      thumbnail: pickBestThumbnail(info) || pickBestThumbnail(firstEntry),
      duration: validEntries.reduce((acc, e) => acc + Number(e.duration || 0), 0) || null,
      viewCount: null,
      uploadDate: null,
      entryCount: validEntries.length,
      entries: validEntries.slice(0, 50).map((e, idx) => ({
        index: idx + 1,
        id: e.id || String(idx + 1),
        title: e.title || `Vídeo ${idx + 1}`,
        url: e.webpage_url || e.url || url,
        duration: e.duration || null,
        thumbnail: pickBestThumbnail(e)
      })),
      ...formatSummary,
      warning
    };
  }

  // Vídeo único
  const formatSummary = summarizeFormats(info, platform.id);

  return {
    url: info.webpage_url || url,
    platform,
    isPlaylist: false,
    isCarousel: false,
    hasPlaylistParam,
    id: info.id || null,
    title: info.title || 'Vídeo sem título',
    uploader: info.uploader || info.channel || info.creator || platform.name,
    thumbnail: pickBestThumbnail(info),
    duration: Number(info.duration || 0) || null,
    viewCount: Number(info.view_count || 0) || null,
    likeCount: Number(info.like_count || 0) || null,
    uploadDate: info.upload_date || null,
    description: (info.description || '').slice(0, 260),
    entryCount: 1,
    entries: [],
    ...formatSummary,
    warning
  };
}

/**
 * Monta os argumentos do yt-dlp para download de vídeo ou áudio com máxima estabilidade.
 */
export function buildDownloadArgs(job, settings, strategy = {}) {
  const outputDir = job.outputDir || settings.downloadDir;
  fs.mkdirSync(outputDir, { recursive: true });

  const args = buildCommonArgs(settings, {
    skipCookies: Boolean(strategy.skipCookies),
    youtubeFallbackClient: Boolean(strategy.youtubeFallbackClient)
  });

  // Template de progresso estruturado para SSE determinístico
  args.push(
    '--newline',
    '--progress',
    '--progress-template',
    'download:VELO_PROG|%(progress.status)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(progress.fragment_index)s|%(progress.fragment_count)s|%(info.playlist_index)s|%(info.n_entries)s',
    '--progress-template',
    'postprocess:VELO_POST|%(progress.status)s|%(progress.postprocessor)s',
    '--print',
    'after_move:VELO_FILE|%(filepath)s',
    '--windows-filenames',
    '--trim-filenames',
    '140',
    '--concurrent-fragments',
    String(settings.concurrentFragments || 4)
  );

  if (job.isPlaylist) {
    args.push('--yes-playlist');
    const folderTemplate = path.join(
      outputDir,
      '%(playlist_title,title).80B',
      '%(playlist_index)02d - %(title).110B [%(id)s].%(ext)s'
    );
    args.push('-o', folderTemplate);
  } else {
    args.push('--no-playlist');
    const suffix = job.mode === 'audio' ? '' : job.resolution && job.resolution !== 'best' ? ` (${job.resolution}p)` : '';
    const fileTemplate = path.join(outputDir, `%(title).110B${suffix} [%(id)s].%(ext)s`);
    args.push('-o', fileTemplate);
  }

  // Corte de trecho opcional (Trim)
  if (job.trimStart || job.trimEnd) {
    const start = normalizeTimecode(job.trimStart) || '00:00:00';
    const end = normalizeTimecode(job.trimEnd) || 'inf';
    args.push('--download-sections', `*${start}-${end}`, '--force-keyframes-at-cuts');
  }

  const embedMeta = job.embedMetadata ?? settings.embedMetadata;
  const embedThumb = !strategy.skipPostprocessExtras && (job.embedThumbnail ?? settings.embedThumbnail);

  if (job.mode === 'audio') {
    const audioFormat = job.audioFormat || settings.audioFormat || 'mp3';
    const audioQuality = String(job.audioQuality || settings.audioQuality || '320');

    args.push('-f', 'bestaudio/best', '-x', '--audio-format', audioFormat);
    if (audioFormat === 'mp3' || audioFormat === 'm4a') {
      args.push('--audio-quality', `${audioQuality}K`);
    } else {
      args.push('--audio-quality', '0');
    }

    if (embedMeta) args.push('--embed-metadata');
    if (embedThumb && audioFormat !== 'wav') {
      args.push('--embed-thumbnail', '--convert-thumbnails', 'jpg');
    }
  } else {
    // MODO VÍDEO
    const resNum = Number(job.resolution);
    const hasResLimit = Number.isFinite(resNum) && resNum > 0;
    const compatMp4 = job.compatibilityMp4 ?? settings.compatibilityMp4;
    const removeWatermark = job.removeWatermark ?? settings.removeWatermark;
    const isTikTok = job.platform?.id === 'tiktok';
    const isVertical = job.orientation === 'vertical';

    if (strategy.fallbackFormat) {
      // Fallback ultra-seguro quando o seletor específico falhou
      if (isTikTok && removeWatermark) {
        args.push('-f', 'bv*[format_id!*=watermark]+ba/b[format_id!*=watermark]/bv*+ba/b');
      } else {
        args.push('-f', 'bv*+ba/b');
      }
      args.push('--merge-output-format', 'mp4');
    } else {
      const dimProp = isVertical ? 'width' : 'height';
      const wmFilter = isTikTok && removeWatermark ? '[format_id!*=watermark][format_note!*=watermarked]' : '';

      if (hasResLimit) {
        // Aceita a resolução exata respeitando orientação (vertical ou horizontal)
        const fExpr = [
          `bv*${wmFilter}[${dimProp}<=${resNum}]+ba`,
          `b${wmFilter}[${dimProp}<=${resNum}]`,
          `bv*${wmFilter}+ba`,
          `b${wmFilter}`,
          'bv*+ba',
          'b'
        ].join('/');
        args.push('-f', fExpr);

        // Ordenação inteligente: resolução primeiro, depois H.264/AAC quando compatibilidade está ativa
        if (compatMp4) {
          args.push('-S', `res:${resNum},vcodec:h264,acodec:aac,ext:mp4:m4a`);
        } else {
          args.push('-S', `res:${resNum},fps,ext:mp4:m4a`);
        }
      } else {
        const fExpr = wmFilter
          ? `bv*${wmFilter}+ba/b${wmFilter}/bv*+ba/b`
          : 'bv*+ba/b';
        args.push('-f', fExpr);

        if (compatMp4) {
          args.push('-S', 'vcodec:h264,acodec:aac,ext:mp4:m4a');
        } else {
          args.push('-S', 'res,fps,ext:mp4:m4a');
        }
      }

      args.push('--merge-output-format', 'mp4');
      if (compatMp4) {
        args.push('--remux-video', 'mp4');
      }
    }

    // Em vídeos MP4 evitamos --embed-thumbnail para não criar uma faixa extra MJPEG que confunde alguns players;
    // o próprio Windows Explorer já gera a miniatura do vídeo automaticamente.
    if (embedMeta) args.push('--embed-metadata');

    const embedSubs = !strategy.skipPostprocessExtras && (job.embedSubtitles ?? settings.embedSubtitles);
    if (embedSubs) {
      args.push(
        '--write-subs',
        '--write-auto-subs',
        '--embed-subs',
        '--sub-langs',
        settings.subtitleLangs || 'pt,pt-BR,en'
      );
    }
  }

  args.push(job.url);
  return args;
}

function normalizeTimecode(val) {
  if (!val) return '';
  const cleaned = String(val).trim();
  if (!cleaned) return '';
  if (/^\d{1,2}:\d{2}(:\d{2})?(\.\d+)?$/.test(cleaned)) {
    return cleaned;
  }
  if (/^\d+(\.\d+)?$/.test(cleaned)) {
    return cleaned;
  }
  return '';
}
