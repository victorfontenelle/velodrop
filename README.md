# VeloDrop — Downloader Desktop Moderno (Rust + Tauri v2)

Aplicativo desktop leve e moderno para baixar vídeos, áudios MP3, GIFs e figurinhas do **YouTube, Instagram (Reels, Posts e Stories), TikTok (sem marca d'água)** e mais de 1.000 sites — alimentado por **`yt-dlp`**, **`FFmpeg`** e **`QuickJS-NG`**.

> **Download pronto para Windows (x64):** baixe o instalador `VeloDrop_1.1.0_x64-setup.exe` diretamente na aba [**Releases**](https://github.com/victorfontenelle/velodrop/releases/latest) — já vem com `yt-dlp` (Nightly), `FFmpeg` e `QuickJS-NG` embutidos (sem precisar instalar Node.js nem Python).

---

## Principais Recursos

- **Visual Obsidian Pro + Sidebar Studio:** interface nativa inspirada em Linear/Raycast com barra lateral fixa (`Baixar`, `Fila ao Vivo`, `Histórico`, `Lote`), tema escuro Obsidian e claro Porcelain, atalhos de teclado (`Ctrl+V`, `1–4`, `Ctrl+,`), drag-and-drop global de links e acento cromático adaptativo por plataforma (**YouTube**, **Instagram** e **TikTok**).
- **Escolha real de resolução:** detecta automaticamente **4K (2160p), 2K (1440p), Full HD (1080p), HD (720p), 480p e 360p**, respeitando vídeos verticais 9:16 (Shorts, Reels e TikTok) e `60fps`.
- **Compatibilidade real com WhatsApp (`H.264 + AAC LC`):** inspeciona os codecs reais com `ffprobe` e converte automaticamente vídeos em `VP9 / AV1 / HEVC / Opus / HE-AAC` para `H.264 (yuv420p) + AAC LC + faststart`.
- **Áudio em alta fidelidade:** extração em **MP3, M4A, FLAC ou WAV** (até **320 kbps**) com **capa embutida** e **tags ID3**.
- **GIF & Figurinha para WhatsApp:**
  - **GIF Animado (`.gif`)** com paleta otimizada em 2 passagens (`palettegen` + `paletteuse`) e proteção automática de tamanho (≤ 15 MB).
  - **Figurinha Animada (`.webp`)** em `512px` via `libwebp_anim`.
  - **Figurinha c/ Áudio (`.mp4` • 5s • 512px)** pronto para o criador nativo de figurinhas com som do WhatsApp.
- **TikTok sem marca d'água:** prioriza automaticamente o fluxo limpo sem marca d'água quando disponível.
- **Corte de trecho (Trim), Playlists, Carrosséis do Instagram e Lote de links:** fila paralela com progresso em tempo real via SSE e player embutido com streaming HTTP 206.
- **Arquitetura anti-erro:**
  - Atualização do `yt-dlp` em **1 clique** dentro de **Ajustes → Motor & Atualização** (salvo em `AppData`, sem precisar de Administrador).
  - Suporte a **Cookies (`cookies.txt` ou navegador)** em **Ajustes → Cookies** para Reels/Stories do Instagram e vídeos restritos do YouTube.
  - Recuperação automática em falhas de rede, formato ou cliente YouTube.

---

## Arquitetura

| Camada | Tecnologia |
| :--- | :--- |
| **App Desktop (principal)** | **Rust + Tauri v2** (`src-tauri/`) + WebView2 nativo do Windows (~6 MB o binário, ~40–80 MB RAM parado) |
| **Servidor embarcado** | **Axum 0.8 + Tokio** (SSE em tempo real, proxy de thumbnails e streaming HTTP 206) |
| **Interface** | HTML5, CSS3 e JavaScript modular embutidos no executável (`public/`) |
| **Motores de mídia** | `yt-dlp`, `FFmpeg` (build shared), `FFprobe` e `QuickJS-NG` (`1,8 MB`) |
| **Alternativa Node/Electron** | Mantida em `server/` e `electron/` para desenvolvimento rápido |

---

## Como compilar localmente (Windows)

### Pré-requisitos
- **Node.js** 18+
- **Rust** (`rustup` — `msvc` ou `gnullvm` + `llvm-mingw`)

### Passo a passo

```bash
# 1. Instalar dependências de build (Tauri CLI)
npm install

# 2. Baixar os motores enxutos (yt-dlp, FFmpeg shared e QuickJS-NG) em src-tauri/resources/bin
node scripts/install-slim-binaries.js

# 3. Compilar o executável e o instalador NSIS em Rust + Tauri v2
npm run build:rust
```

O instalador gerado ficará em `src-tauri/target/release/bundle/nsis/VeloDrop_1.1.0_x64-setup.exe`.

### Rodar via Node.js (modo desenvolvimento rápido)

```bash
node scripts/install-binaries.js
npm run server
# Acesse http://127.0.0.1:3847
```

---

## Aviso
Utilize o VeloDrop respeitando direitos autorais e os termos de uso de cada plataforma (para uso pessoal, backups ou conteúdo autorizado). Conteúdos protegidos por DRM não são suportados.
