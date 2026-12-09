import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { getYtDlpPath, loadHistory, saveHistory, loadSettings } from './config.js';
import { buildDownloadArgs, detectPlatform, getYtDlpSpawnEnv, normalizeUrl } from './engine.js';
import { classifyError } from './errors.js';

export class DownloadQueue {
  constructor() {
    this.jobs = new Map();
    this.activeProcesses = new Map();
    this.history = loadHistory();
    this.sseClients = new Set();
  }

  addSseClient(res) {
    this.sseClients.add(res);
    res.on('close', () => {
      this.sseClients.delete(res);
    });
  }

  broadcast(event, payload) {
    const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of this.sseClients) {
      try {
        res.write(data);
      } catch {
        this.sseClients.delete(res);
      }
    }
  }

  getState() {
    return {
      jobs: Array.from(this.jobs.values()).sort((a, b) => b.createdAt - a.createdAt),
      history: this.history
    };
  }

  enqueue(payload) {
    const settings = loadSettings();
    const url = normalizeUrl(payload.url);
    const platform = payload.platform || detectPlatform(url);
    const id = crypto.randomUUID().slice(0, 12);

    const job = {
      id,
      url,
      platform,
      title: payload.title || url,
      uploader: payload.uploader || platform.name,
      thumbnail: payload.thumbnail || null,
      duration: payload.duration || null,
      mode: payload.mode === 'audio' ? 'audio' : 'video',
      resolution: payload.resolution || settings.defaultResolution || '1080',
      orientation: payload.orientation || 'landscape',
      audioFormat: payload.audioFormat || settings.audioFormat || 'mp3',
      audioQuality: String(payload.audioQuality || settings.audioQuality || '320'),
      compatibilityMp4:
        payload.compatibilityMp4 !== undefined ? Boolean(payload.compatibilityMp4) : settings.compatibilityMp4,
      removeWatermark:
        payload.removeWatermark !== undefined ? Boolean(payload.removeWatermark) : settings.removeWatermark,
      embedThumbnail:
        payload.embedThumbnail !== undefined ? Boolean(payload.embedThumbnail) : settings.embedThumbnail,
      embedMetadata:
        payload.embedMetadata !== undefined ? Boolean(payload.embedMetadata) : settings.embedMetadata,
      embedSubtitles:
        payload.embedSubtitles !== undefined ? Boolean(payload.embedSubtitles) : settings.embedSubtitles,
      isPlaylist: Boolean(payload.isPlaylist),
      trimStart: payload.trimStart || '',
      trimEnd: payload.trimEnd || '',
      outputDir: payload.outputDir || settings.downloadDir,

      // Estado em tempo real
      status: 'queued', // queued | downloading | processing | completed | error | cancelled
      stage: 'Na fila...',
      progress: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      speed: 0,
      eta: null,
      playlistIndex: null,
      playlistTotal: null,
      filePath: null,
      fileSize: null,
      error: null,
      attempt: 1,
      createdAt: Date.now(),
      completedAt: null
    };

    this.jobs.set(id, job);
    this.broadcast('job:update', job);
    this._processNext();
    return job;
  }

  cancel(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return false;

    const proc = this.activeProcesses.get(jobId);
    job.status = 'cancelled';
    job.stage = 'Cancelado pelo usuário';
    job.speed = 0;
    job.eta = null;

    if (proc) {
      this.activeProcesses.delete(jobId);
      try {
        // No Windows, taskkill /T garante encerramento do yt-dlp e ffmpeg filhos
        spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore'
        });
      } catch {
        try {
          proc.kill();
        } catch {
          // ignore
        }
      }
    }

    this.broadcast('job:update', job);
    this._processNext();
    return true;
  }

  retry(jobId) {
    const existing = this.jobs.get(jobId);
    if (existing) {
      existing.status = 'queued';
      existing.stage = 'Recolocado na fila...';
      existing.progress = 0;
      existing.downloadedBytes = 0;
      existing.speed = 0;
      existing.eta = null;
      existing.error = null;
      existing.attempt = 1;
      existing.completedAt = null;
      this.broadcast('job:update', existing);
      this._processNext();
      return existing;
    }

    const fromHistory = this.history.find((h) => h.id === jobId);
    if (fromHistory) {
      return this.enqueue(fromHistory);
    }
    return null;
  }

  removeJob(jobId) {
    if (this.activeProcesses.has(jobId)) {
      this.cancel(jobId);
    }
    const deleted = this.jobs.delete(jobId);
    if (deleted) {
      this.broadcast('job:remove', { id: jobId });
    }
    return deleted;
  }

  clearFinishedJobs() {
    for (const [id, job] of this.jobs.entries()) {
      if (['completed', 'error', 'cancelled'].includes(job.status)) {
        this.jobs.delete(id);
      }
    }
    this.broadcast('queue:sync', this.getState());
  }

  removeHistoryItem(id) {
    this.history = saveHistory(this.history.filter((item) => item.id !== id));
    this.broadcast('history:update', this.history);
  }

  clearHistory() {
    this.history = saveHistory([]);
    this.broadcast('history:update', this.history);
  }

  _processNext() {
    const settings = loadSettings();
    const maxConcurrent = Math.min(4, Math.max(1, Number(settings.concurrentDownloads) || 2));

    while (this.activeProcesses.size < maxConcurrent) {
      const nextJob = Array.from(this.jobs.values())
        .sort((a, b) => a.createdAt - b.createdAt)
        .find((j) => j.status === 'queued');

      if (!nextJob) break;
      this._runJob(nextJob, {});
    }
  }

  async _runJob(job, strategy = {}) {
    const settings = loadSettings();
    job.status = 'downloading';
    job.stage =
      job.attempt > 1
        ? `Tentativa ${job.attempt} (modo alternativo)...`
        : 'Iniciando conexão...';
    job.error = null;
    this.broadcast('job:update', job);

    const result = await this._executeYtDlp(job, settings, strategy);

    // Se foi cancelado durante a execução, não faz nada
    if (job.status === 'cancelled') {
      this._processNext();
      return;
    }

    if (result.ok) {
      job.status = 'completed';
      job.progress = 100;
      job.speed = 0;
      job.eta = 0;
      job.stage = 'Concluído';
      job.completedAt = Date.now();

      if (result.filePath && fs.existsSync(result.filePath)) {
        job.filePath = result.filePath;
        try {
          job.fileSize = fs.statSync(result.filePath).size;
        } catch {
          // ignore
        }
      } else {
        job.filePath = result.filePath || job.outputDir;
      }

      this._recordHistory(job);
      this.broadcast('job:update', job);
      this._processNext();
      return;
    }

    // Falhou -> tenta auto-recuperação inteligente até 2 estratégias extras
    const classified = classifyError(result.rawOutput, job.platform?.id);

    if (job.attempt < 3) {
      const nextStrategy = { ...strategy };
      let shouldRetry = false;
      let retryLabel = '';

      if (classified.canRetryWithoutBrowserCookies && !strategy.skipCookies) {
        nextStrategy.skipCookies = true;
        shouldRetry = true;
        retryLabel = 'Cookies bloqueados pelo Windows — tentando sem cookies...';
      } else if (classified.canRetryWithFallbackFormat && !strategy.fallbackFormat) {
        nextStrategy.fallbackFormat = true;
        shouldRetry = true;
        retryLabel = 'Formato exato indisponível — ajustando para melhor formato compatível...';
      } else if (
        classified.canRetryWithFallbackClient &&
        job.platform?.id === 'youtube' &&
        !strategy.youtubeFallbackClient
      ) {
        nextStrategy.youtubeFallbackClient = true;
        shouldRetry = true;
        retryLabel = 'Tentando cliente alternativo do YouTube...';
      } else if (classified.canRetryWithoutPostprocessExtras && !strategy.skipPostprocessExtras) {
        nextStrategy.skipPostprocessExtras = true;
        shouldRetry = true;
        retryLabel = 'Retentando sem pós-processamento opcional (capa/legenda)...';
      }

      if (shouldRetry) {
        job.attempt += 1;
        job.progress = 0;
        job.stage = retryLabel;
        this.broadcast('job:update', job);
        await this._runJob(job, nextStrategy);
        return;
      }
    }

    job.status = 'error';
    job.speed = 0;
    job.eta = null;
    job.stage = classified.title;
    job.error = classified;
    this.broadcast('job:update', job);
    this._processNext();
  }

  cancelAll() {
    for (const jobId of Array.from(this.activeProcesses.keys())) {
      this.cancel(jobId);
    }
    for (const res of this.sseClients) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    this.sseClients.clear();
  }

  _executeYtDlp(job, settings, strategy) {
    return new Promise((resolve) => {
      const ytdlpPath = getYtDlpPath();
      if (!fs.existsSync(ytdlpPath)) {
        return resolve({ ok: false, rawOutput: 'Motor yt-dlp.exe não encontrado.' });
      }

      let args;
      try {
        args = buildDownloadArgs(job, settings, strategy);
      } catch (err) {
        return resolve({ ok: false, rawOutput: err.message });
      }

      const child = spawn(ytdlpPath, args, {
        windowsHide: true,
        env: getYtDlpSpawnEnv()
      });

      this.activeProcesses.set(job.id, child);

      let rawOutput = '';
      let finalFilePath = null;
      let stdoutBuffer = '';
      let lastEmitAt = 0;

      const handleLine = (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;

        if (trimmed.startsWith('VELO_PROG|')) {
          const parts = trimmed.split('|');
          const status = parts[1];
          const downloaded = parseNum(parts[2]);
          const total = parseNum(parts[3]) || parseNum(parts[4]);
          const speed = parseNum(parts[5]);
          const eta = parseNum(parts[6]);
          const fragIdx = parseNum(parts[7]);
          const fragCnt = parseNum(parts[8]);
          const plIdx = parseNum(parts[9]);
          const plTotal = parseNum(parts[10]);

          if (plIdx && plTotal) {
            job.playlistIndex = plIdx;
            job.playlistTotal = plTotal;
          }

          if (status === 'downloading') {
            job.status = 'downloading';
            if (downloaded !== null) job.downloadedBytes = downloaded;
            if (total !== null && total > 0) {
              job.totalBytes = total;
              job.progress = Math.min(99, Math.max(0, Math.round((downloaded / total) * 1000) / 10));
            } else if (fragIdx !== null && fragCnt && fragCnt > 0) {
              job.progress = Math.min(99, Math.round((fragIdx / fragCnt) * 1000) / 10);
            }
            if (speed !== null) job.speed = speed;
            if (eta !== null) job.eta = eta;

            const plPrefix = job.playlistIndex && job.playlistTotal ? `[${job.playlistIndex}/${job.playlistTotal}] ` : '';
            job.stage = `${plPrefix}${job.mode === 'audio' ? 'Baixando áudio...' : 'Baixando vídeo...'}`;
          } else if (status === 'finished') {
            job.status = 'processing';
            job.progress = Math.max(job.progress, 99);
            job.speed = 0;
            job.eta = 0;
            job.stage =
              job.mode === 'audio'
                ? `Convertendo para ${job.audioFormat.toUpperCase()}...`
                : 'Mesclando vídeo e áudio (FFmpeg)...';
          }

          const now = Date.now();
          if (now - lastEmitAt >= 180 || status === 'finished') {
            lastEmitAt = now;
            this.broadcast('job:update', job);
          }
          return;
        }

        if (trimmed.startsWith('VELO_POST|')) {
          const parts = trimmed.split('|');
          const ppName = parts[2] || '';
          job.status = 'processing';
          job.progress = 99;
          job.speed = 0;
          job.stage = translatePostprocessor(ppName, job.audioFormat);
          this.broadcast('job:update', job);
          return;
        }

        if (trimmed.startsWith('VELO_FILE|')) {
          const captured = trimmed.slice('VELO_FILE|'.length).trim();
          if (captured && captured !== 'NA') {
            finalFilePath = captured;
          }
          return;
        }

        rawOutput += `${trimmed}\n`;
        if (rawOutput.length > 8000) {
          rawOutput = rawOutput.slice(-6000);
        }
      };

      child.stdout.on('data', (chunk) => {
        stdoutBuffer += chunk.toString('utf8');
        const lines = stdoutBuffer.split(/\r?\n/);
        stdoutBuffer = lines.pop() || '';
        for (const l of lines) handleLine(l);
      });

      child.stderr.on('data', (chunk) => {
        const text = chunk.toString('utf8');
        rawOutput += text;
        if (rawOutput.length > 8000) {
          rawOutput = rawOutput.slice(-6000);
        }
      });

      child.on('error', (err) => {
        this.activeProcesses.delete(job.id);
        resolve({ ok: false, rawOutput: `${rawOutput}\n${err.message}` });
      });

      child.on('close', (code) => {
        if (stdoutBuffer.trim()) handleLine(stdoutBuffer);
        this.activeProcesses.delete(job.id);
        if (code === 0) {
          resolve({ ok: true, filePath: finalFilePath });
        } else {
          resolve({ ok: false, rawOutput: rawOutput || `yt-dlp finalizou com código ${code}` });
        }
      });
    });
  }

  _recordHistory(job) {
    const entry = {
      id: job.id,
      url: job.url,
      platform: job.platform,
      title: job.title,
      uploader: job.uploader,
      thumbnail: job.thumbnail,
      duration: job.duration,
      mode: job.mode,
      resolution: job.resolution,
      audioFormat: job.audioFormat,
      audioQuality: job.audioQuality,
      filePath: job.filePath,
      fileName: job.filePath ? path.basename(job.filePath) : job.title,
      fileSize: job.fileSize,
      outputDir: job.outputDir,
      completedAt: job.completedAt || Date.now()
    };

    this.history = saveHistory([entry, ...this.history.filter((h) => h.id !== entry.id)]);
    this.broadcast('history:update', this.history);
  }
}

function parseNum(val) {
  if (!val || val === 'NA' || val === 'None') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function translatePostprocessor(name, audioFormat = 'mp3') {
  const n = String(name || '').toLowerCase();
  if (n.includes('extractaudio')) return `Convertendo áudio para ${audioFormat.toUpperCase()}...`;
  if (n.includes('merger')) return 'Unindo vídeo e áudio (FFmpeg)...';
  if (n.includes('remux')) return 'Otimizando container MP4...';
  if (n.includes('embedthumbnail')) return 'Embutindo capa no arquivo...';
  if (n.includes('metadata')) return 'Gravando metadados...';
  if (n.includes('embedsubtitle')) return 'Embutindo legendas...';
  return 'Finalizando arquivo com FFmpeg...';
}
