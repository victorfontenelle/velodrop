/**
 * Classifica e traduz erros técnicos do yt-dlp / FFmpeg para mensagens claras em português,
 * além de indicar ações automáticas de recuperação (fallback) ou dicas ao usuário.
 */

export function classifyError(rawOutput = '', platform = 'other') {
  const text = String(rawOutput || '');
  const lower = text.toLowerCase();

  // 1. Cookies bloqueados pelo Windows DPAPI / Chrome App-Bound Encryption
  if (
    lower.includes('could not copy chrome cookie database') ||
    lower.includes('failed to decrypt with dpapi') ||
    lower.includes('app-bound') ||
    lower.includes('could not find chrome cookies') ||
    lower.includes('cannot access cookies')
  ) {
    return {
      code: 'COOKIE_DPAPI_LOCKED',
      title: 'Cookies do navegador bloqueados pelo Windows',
      message:
        'O Chrome/Edge no Windows criptografa os cookies enquanto está aberto. Use o Firefox nas Configurações ou importe um arquivo cookies.txt.',
      suggestion: 'open_cookies',
      canRetryWithoutBrowserCookies: true,
      raw: trimRaw(text)
    };
  }

  // 2. YouTube Anti-bot / Verificação de idade / Login
  if (
    lower.includes("sign in to confirm you're not a bot") ||
    lower.includes('sign in to confirm your age') ||
    lower.includes('confirm your age') ||
    lower.includes('members-only') ||
    lower.includes('join this channel to get access')
  ) {
    return {
      code: 'YOUTUBE_AUTH_REQUIRED',
      title: 'YouTube solicitou autenticação',
      message:
        'Este vídeo exige confirmação anti-bot, idade ou conta logada. Importe um arquivo cookies.txt ou selecione o Firefox em Configurações.',
      suggestion: 'open_cookies',
      canRetryWithFallbackClient: true,
      raw: trimRaw(text)
    };
  }

  // 3. Instagram exige login ou rate-limit
  if (
    platform === 'instagram' &&
    (lower.includes('login required') ||
      lower.includes('rate-limit') ||
      lower.includes('requested content is not available') ||
      lower.includes('empty media') ||
      lower.includes('instagram sent an empty') ||
      lower.includes('use --cookies') ||
      lower.includes('there is no video in this post'))
  ) {
    if (lower.includes('there is no video in this post')) {
      return {
        code: 'INSTAGRAM_NO_VIDEO',
        title: 'Post sem vídeo detectado',
        message:
          'Este link do Instagram parece conter apenas imagens estáticas (sem vídeo).',
        suggestion: 'none',
        raw: trimRaw(text)
      };
    }
    return {
      code: 'INSTAGRAM_AUTH_REQUIRED',
      title: 'Instagram exigiu login ou limitou o acesso',
      message:
        'O Instagram bloqueia downloads anônimos com frequência. Importe seu cookies.txt (com sua conta logada no Instagram) nas Configurações para liberar.',
      suggestion: 'open_cookies',
      raw: trimRaw(text)
    };
  }

  // 4. TikTok bloqueio / extrator desatualizado / região
  if (
    platform === 'tiktok' &&
    (lower.includes('your ip address is blocked') ||
      lower.includes('unable to extract webpage video data') ||
      lower.includes('status code 10204') ||
      lower.includes('not available in your country'))
  ) {
    return {
      code: 'TIKTOK_BLOCKED',
      title: 'TikTok bloqueou temporariamente a extração',
      message:
        'Tente clicar em "Atualizar motor (yt-dlp)" nas Configurações. Se o vídeo for restrito ou privado, importe os cookies do TikTok.',
      suggestion: 'update_engine',
      raw: trimRaw(text)
    };
  }

  // 5. DRM protegido
  if (lower.includes('drm protected') || lower.includes('widevine') || lower.includes('is drm')) {
    return {
      code: 'DRM_PROTECTED',
      title: 'Conteúdo protegido por DRM',
      message:
        'Este conteúdo possui proteção DRM (como filmes pagos/alugados ou transmissões protegidas) e não pode ser baixado.',
      suggestion: 'none',
      raw: trimRaw(text)
    };
  }

  // 6. Vídeo indisponível / privado / removido
  if (
    lower.includes('video unavailable') ||
    lower.includes('private video') ||
    lower.includes('this video is private') ||
    lower.includes('has been removed') ||
    lower.includes('account associated with this video has been terminated') ||
    lower.includes('not available')
  ) {
    return {
      code: 'MEDIA_UNAVAILABLE',
      title: 'Vídeo indisponível ou privado',
      message:
        'O link aponta para um vídeo privado, removido ou indisponível na sua região. Se você tem acesso a ele logado, tente ativar Cookies.',
      suggestion: 'open_cookies',
      raw: trimRaw(text)
    };
  }

  // 7. Formato não disponível
  if (lower.includes('requested format is not available')) {
    return {
      code: 'FORMAT_UNAVAILABLE',
      title: 'Formato escolhido indisponível',
      message:
        'A resolução ou codec específico não está disponível para este vídeo. Tentando formato compatível alternativo.',
      suggestion: 'retry_fallback',
      canRetryWithFallbackFormat: true,
      raw: trimRaw(text)
    };
  }

  // 8. Erro 403 / assinatura / motor desatualizado
  if (
    lower.includes('http error 403') ||
    lower.includes('unable to extract') ||
    lower.includes('nsig extraction failed') ||
    lower.includes('signature extraction failed') ||
    lower.includes('sabr')
  ) {
    return {
      code: 'EXTRACTOR_OUTDATED',
      title: 'Plataforma alterou a proteção (Erro 403 / Extrator)',
      message:
        'A plataforma atualizou o sistema interno. Clique em "Atualizar motor (yt-dlp)" nas Configurações para baixar a correção mais recente.',
      suggestion: 'update_engine',
      canRetryWithFallbackClient: true,
      raw: trimRaw(text)
    };
  }

  // 9. URL inválida / não suportada
  if (lower.includes('unsupported url') || lower.includes('is not a valid url')) {
    return {
      code: 'INVALID_URL',
      title: 'Link inválido ou não suportado',
      message:
        'Verifique se o link foi copiado por completo e se aponta diretamente para um vídeo, Reel, Short ou post.',
      suggestion: 'none',
      raw: trimRaw(text)
    };
  }

  // 10. Sem internet / DNS / Timeout
  if (
    lower.includes('getaddrinfo failed') ||
    lower.includes('timed out') ||
    lower.includes('connection reset') ||
    lower.includes('unable to download webpage') ||
    lower.includes('network is unreachable')
  ) {
    return {
      code: 'NETWORK_ERROR',
      title: 'Falha de conexão com o servidor',
      message:
        'Não foi possível conectar à plataforma. Verifique sua internet ou tente novamente em alguns segundos.',
      suggestion: 'retry',
      raw: trimRaw(text)
    };
  }

  // 11. FFmpeg / pós-processamento
  if (lower.includes('ffmpeg') || lower.includes('postprocessing')) {
    return {
      code: 'FFMPEG_ERROR',
      title: 'Erro ao converter/mesclar arquivo',
      message:
        'Ocorreu uma falha ao processar o áudio/vídeo com o FFmpeg. Verifique o espaço em disco ou tente novamente.',
      suggestion: 'retry',
      canRetryWithoutPostprocessExtras: true,
      raw: trimRaw(text)
    };
  }

  // Genérico
  return {
    code: 'UNKNOWN_ERROR',
    title: 'Não foi possível concluir a operação',
    message:
      extractMeaningfulErrorLine(text) ||
      'Ocorreu um erro inesperado. Tente atualizar o motor yt-dlp nas Configurações ou tentar novamente.',
    suggestion: 'update_engine',
    raw: trimRaw(text)
  };
}

function extractMeaningfulErrorLine(text) {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const errLine = lines.find((l) => l.startsWith('ERROR:'));
  if (errLine) {
    return errLine.replace(/^ERROR:\s*/i, '').slice(0, 220);
  }
  return lines[lines.length - 1]?.slice(0, 220) || '';
}

function trimRaw(text) {
  return text.trim().slice(-1200);
}
