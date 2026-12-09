use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassifiedError {
    pub code: String,
    pub title: String,
    pub message: String,
    pub suggestion: String,
    #[serde(default)]
    pub can_retry_without_browser_cookies: bool,
    #[serde(default)]
    pub can_retry_with_fallback_client: bool,
    #[serde(default)]
    pub can_retry_with_fallback_format: bool,
    #[serde(default)]
    pub can_retry_without_postprocess_extras: bool,
    pub raw: String,
}

fn trim_raw(text: &str) -> String {
    let trimmed = text.trim();
    if trimmed.len() <= 1200 {
        return trimmed.to_string();
    }
    let mut start = trimmed.len().saturating_sub(1200);
    while !trimmed.is_char_boundary(start) && start < trimmed.len() {
        start += 1;
    }
    trimmed[start..].to_string()
}

fn extract_meaningful_line(text: &str) -> String {
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    if let Some(err_line) = lines.iter().find(|l| l.starts_with("ERROR:")) {
        let stripped = err_line.trim_start_matches("ERROR:").trim();
        return stripped.chars().take(220).collect();
    }
    lines
        .last()
        .map(|l| l.chars().take(220).collect())
        .unwrap_or_default()
}

pub fn classify_error(raw_output: &str, platform: &str) -> ClassifiedError {
    let lower = raw_output.to_lowercase();
    let raw = trim_raw(raw_output);

    if lower.contains("could not copy chrome cookie database")
        || lower.contains("failed to decrypt with dpapi")
        || lower.contains("app-bound")
        || lower.contains("could not find chrome cookies")
        || lower.contains("cannot access cookies")
    {
        return ClassifiedError {
            code: "COOKIE_DPAPI_LOCKED".into(),
            title: "Cookies do navegador bloqueados pelo Windows".into(),
            message: "O Chrome/Edge no Windows criptografa os cookies enquanto está aberto. Use o Firefox nas Configurações ou importe um arquivo cookies.txt.".into(),
            suggestion: "open_cookies".into(),
            can_retry_without_browser_cookies: true,
            can_retry_with_fallback_client: false,
            can_retry_with_fallback_format: false,
            can_retry_without_postprocess_extras: false,
            raw,
        };
    }

    if lower.contains("sign in to confirm you're not a bot")
        || lower.contains("sign in to confirm your age")
        || lower.contains("confirm your age")
        || lower.contains("members-only")
        || lower.contains("join this channel to get access")
    {
        return ClassifiedError {
            code: "YOUTUBE_AUTH_REQUIRED".into(),
            title: "YouTube solicitou autenticação".into(),
            message: "Este vídeo exige confirmação anti-bot, idade ou conta logada. Importe um arquivo cookies.txt ou selecione o Firefox em Configurações.".into(),
            suggestion: "open_cookies".into(),
            can_retry_without_browser_cookies: false,
            can_retry_with_fallback_client: true,
            can_retry_with_fallback_format: false,
            can_retry_without_postprocess_extras: false,
            raw,
        };
    }

    if platform == "instagram"
        && (lower.contains("login required")
            || lower.contains("rate-limit")
            || lower.contains("requested content is not available")
            || lower.contains("empty media")
            || lower.contains("instagram sent an empty")
            || lower.contains("use --cookies")
            || lower.contains("there is no video in this post"))
    {
        if lower.contains("there is no video in this post") {
            return ClassifiedError {
                code: "INSTAGRAM_NO_VIDEO".into(),
                title: "Post sem vídeo detectado".into(),
                message: "Este link do Instagram parece conter apenas imagens estáticas (sem vídeo).".into(),
                suggestion: "none".into(),
                can_retry_without_browser_cookies: false,
                can_retry_with_fallback_client: false,
                can_retry_with_fallback_format: false,
                can_retry_without_postprocess_extras: false,
                raw,
            };
        }
        return ClassifiedError {
            code: "INSTAGRAM_AUTH_REQUIRED".into(),
            title: "Instagram exigiu login ou limitou o acesso".into(),
            message: "O Instagram bloqueia downloads anônimos com frequência. Importe seu cookies.txt (com sua conta logada no Instagram) nas Configurações para liberar.".into(),
            suggestion: "open_cookies".into(),
            can_retry_without_browser_cookies: false,
            can_retry_with_fallback_client: false,
            can_retry_with_fallback_format: false,
            can_retry_without_postprocess_extras: false,
            raw,
        };
    }

    if platform == "tiktok"
        && (lower.contains("your ip address is blocked")
            || lower.contains("unable to extract webpage video data")
            || lower.contains("status code 10204")
            || lower.contains("not available in your country"))
    {
        return ClassifiedError {
            code: "TIKTOK_BLOCKED".into(),
            title: "TikTok bloqueou temporariamente a extração".into(),
            message: "Tente clicar em \"Atualizar motor (yt-dlp)\" nas Configurações. Se o vídeo for restrito ou privado, importe os cookies do TikTok.".into(),
            suggestion: "update_engine".into(),
            can_retry_without_browser_cookies: false,
            can_retry_with_fallback_client: false,
            can_retry_with_fallback_format: false,
            can_retry_without_postprocess_extras: false,
            raw,
        };
    }

    if lower.contains("drm protected") || lower.contains("widevine") || lower.contains("is drm") {
        return ClassifiedError {
            code: "DRM_PROTECTED".into(),
            title: "Conteúdo protegido por DRM".into(),
            message: "Este conteúdo possui proteção DRM (como filmes pagos/alugados ou transmissões protegidas) e não pode ser baixado.".into(),
            suggestion: "none".into(),
            can_retry_without_browser_cookies: false,
            can_retry_with_fallback_client: false,
            can_retry_with_fallback_format: false,
            can_retry_without_postprocess_extras: false,
            raw,
        };
    }

    if lower.contains("video unavailable")
        || lower.contains("private video")
        || lower.contains("this video is private")
        || lower.contains("has been removed")
        || lower.contains("account associated with this video has been terminated")
        || lower.contains("not available")
    {
        return ClassifiedError {
            code: "MEDIA_UNAVAILABLE".into(),
            title: "Vídeo indisponível ou privado".into(),
            message: "O link aponta para um vídeo privado, removido ou indisponível na sua região. Se você tem acesso a ele logado, tente ativar Cookies.".into(),
            suggestion: "open_cookies".into(),
            can_retry_without_browser_cookies: false,
            can_retry_with_fallback_client: false,
            can_retry_with_fallback_format: false,
            can_retry_without_postprocess_extras: false,
            raw,
        };
    }

    if lower.contains("requested format is not available") {
        return ClassifiedError {
            code: "FORMAT_UNAVAILABLE".into(),
            title: "Formato escolhido indisponível".into(),
            message: "A resolução ou codec específico não está disponível para este vídeo. Tentando formato compatível alternativo.".into(),
            suggestion: "retry_fallback".into(),
            can_retry_without_browser_cookies: false,
            can_retry_with_fallback_client: false,
            can_retry_with_fallback_format: true,
            can_retry_without_postprocess_extras: false,
            raw,
        };
    }

    if lower.contains("http error 403")
        || lower.contains("unable to extract")
        || lower.contains("nsig extraction failed")
        || lower.contains("signature extraction failed")
        || lower.contains("sabr")
    {
        return ClassifiedError {
            code: "EXTRACTOR_OUTDATED".into(),
            title: "Plataforma alterou a proteção (Erro 403 / Extrator)".into(),
            message: "A plataforma atualizou o sistema interno. Clique em \"Atualizar motor (yt-dlp)\" nas Configurações para baixar a correção mais recente.".into(),
            suggestion: "update_engine".into(),
            can_retry_without_browser_cookies: false,
            can_retry_with_fallback_client: true,
            can_retry_with_fallback_format: false,
            can_retry_without_postprocess_extras: false,
            raw,
        };
    }

    if lower.contains("unsupported url") || lower.contains("is not a valid url") {
        return ClassifiedError {
            code: "INVALID_URL".into(),
            title: "Link inválido ou não suportado".into(),
            message: "Verifique se o link foi copiado por completo e se aponta diretamente para um vídeo, Reel, Short ou post.".into(),
            suggestion: "none".into(),
            can_retry_without_browser_cookies: false,
            can_retry_with_fallback_client: false,
            can_retry_with_fallback_format: false,
            can_retry_without_postprocess_extras: false,
            raw,
        };
    }

    if lower.contains("getaddrinfo failed")
        || lower.contains("timed out")
        || lower.contains("connection reset")
        || lower.contains("unable to download webpage")
        || lower.contains("network is unreachable")
    {
        return ClassifiedError {
            code: "NETWORK_ERROR".into(),
            title: "Falha de conexão com o servidor".into(),
            message: "Não foi possível conectar à plataforma. Verifique sua internet ou tente novamente em alguns segundos.".into(),
            suggestion: "retry".into(),
            can_retry_without_browser_cookies: false,
            can_retry_with_fallback_client: false,
            can_retry_with_fallback_format: false,
            can_retry_without_postprocess_extras: false,
            raw,
        };
    }

    if lower.contains("ffmpeg") || lower.contains("postprocessing") {
        return ClassifiedError {
            code: "FFMPEG_ERROR".into(),
            title: "Erro ao converter/mesclar arquivo".into(),
            message: "Ocorreu uma falha ao processar o áudio/vídeo com o FFmpeg. Verifique o espaço em disco ou tente novamente.".into(),
            suggestion: "retry".into(),
            can_retry_without_browser_cookies: false,
            can_retry_with_fallback_client: false,
            can_retry_with_fallback_format: false,
            can_retry_without_postprocess_extras: true,
            raw,
        };
    }

    let extracted = extract_meaningful_line(raw_output);
    ClassifiedError {
        code: "UNKNOWN_ERROR".into(),
        title: "Não foi possível concluir a operação".into(),
        message: if extracted.is_empty() {
            "Ocorreu um erro inesperado. Tente atualizar o motor yt-dlp nas Configurações ou tentar novamente.".into()
        } else {
            extracted
        },
        suggestion: "update_engine".into(),
        can_retry_without_browser_cookies: false,
        can_retry_with_fallback_client: false,
        can_retry_with_fallback_format: false,
        can_retry_without_postprocess_extras: false,
        raw,
    }
}
