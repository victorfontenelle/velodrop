<div align="center">
  <img src="assets/velodrop_icon.png" alt="VeloDrop Logo" width="96" />
  <h1>VeloDrop</h1>
  <p><strong>Downloader desktop leve e moderno para YouTube (4K), Instagram (Reels/Stories), TikTok (sem marca d'água), MP3 e GIF/Figurinhas WhatsApp em Rust + Tauri v2.</strong></p>

  <p>
    <img src="https://img.shields.io/badge/Rust-Tauri%20v2-orange?style=flat-square&logo=rust" alt="Rust + Tauri v2" />
    <img src="https://img.shields.io/badge/Platform-Windows%20x64-06b6d4?style=flat-square" alt="Platform Windows x64" />
    <img src="https://img.shields.io/badge/Engine-yt--dlp%20%2B%20FFmpeg-6366f1?style=flat-square" alt="yt-dlp + FFmpeg" />
    <img src="https://img.shields.io/badge/Release-v1.1.0-10b981?style=flat-square" alt="Release v1.1.0" />
  </p>

  <img src="assets/screenshot.png" alt="VeloDrop Studio Dashboard" width="900" />
</div>

---

## Download (Windows x64)

Acesse a aba **[Releases](https://github.com/victorfontenelle/velodrop/releases/latest)** do repositório e baixe o instalador:

- **`VeloDrop_1.1.0_x64-setup.exe`** *(Recomendado para Windows)* — Instalador rápido com atalho no Menu Iniciar e Área de Trabalho. Já vem com **`yt-dlp` (Nightly)**, **`FFmpeg`** e **`QuickJS-NG`** embutidos (sem precisar instalar Node.js nem Python).

> **Aviso do Windows SmartScreen:** por ser um projeto open-source sem certificado pago de assinatura digital, o Windows pode exibir a tela *"O Windows protegeu o computador"* na primeira execução. Basta clicar em **Mais informações → Executar assim mesmo**.

---

## Principais Recursos

- **Visual Obsidian Pro + Sidebar Studio:** interface nativa inspirada em Linear/Raycast com barra lateral fixa (`Baixar`, `Fila ao Vivo`, `Histórico`, `Lote de Links`), tema escuro Obsidian e claro Porcelain, atalhos de teclado (`Ctrl+V`, `1–4`, `Ctrl+,`), drag-and-drop global de links e acento cromático adaptativo por plataforma (**YouTube**, **Instagram** e **TikTok**).
- **Escolha real de resolução:** detecta automaticamente **4K (2160p), 2K (1440p), Full HD (1080p), HD (720p), 480p e 360p**, respeitando vídeos verticais 9:16 (Shorts, Reels e TikTok) e `60fps`.
- **Compatibilidade real com WhatsApp (`H.264 + AAC LC`):** inspeciona os codecs reais com `ffprobe` e converte automaticamente vídeos em `VP9 / AV1 / HEVC / Opus / HE-AAC` para `H.264 (yuv420p) + AAC LC + faststart`.
- **Áudio em alta fidelidade:** extração em **MP3, M4A, FLAC ou WAV** (até **320 kbps**) com **capa embutida** e **tags ID3**.
- **GIF & Figurinha para WhatsApp:**
  - **GIF Animado (`.gif`)** com paleta otimizada em 2 passagens (`palettegen` + `paletteuse`) e proteção automática de tamanho (≤ 15 MB).
  - **Figurinha Animada (`.webp`)** em `512px` via `libwebp_anim`.
  - **Figurinha + Som (`.mp4` • 5s • 512px)** pronto para o criador nativo de figurinhas com som do WhatsApp.
- **TikTok sem marca d'água:** prioriza automaticamente o fluxo limpo sem marca d'água quando disponível.
- **Corte de trecho (Trim), Playlists, Carrosséis do Instagram e Lote de links:** fila paralela com progresso em tempo real via SSE e player embutido com streaming HTTP 206.
- **Arquitetura anti-erro:**
  - Atualização do `yt-dlp` (canal Nightly) em **1 clique** dentro de **Ajustes → Motor & Atualização** (salvo em `AppData`, sem precisar de Administrador).
  - Suporte a **Cookies (`cookies.txt` ou navegador)** em **Ajustes → Cookies** para Reels/Stories do Instagram e vídeos restritos do YouTube.
  - Recuperação automática em falhas de rede, formato ou cliente YouTube.

---

## Arquitetura

| Camada | Tecnologia |
| :--- | :--- |
| **App Desktop (principal)** | **Rust + Tauri v2** (`src-tauri/`) + WebView2 nativo do Windows (~6 MB o binário, ~40–80 MB RAM parado) |
| **Servidor embarcado** | **Axum 0.8 + Tokio** (SSE em tempo real, proxy de thumbnails e streaming HTTP 206) |
| **Interface** | HTML5, CSS3 e JavaScript modular embutidos no executável (`public/`) |
| **Motores de mídia** | `yt-dlp` (Nightly), `FFmpeg` (build shared), `FFprobe` e `QuickJS-NG` (`1,8 MB`) |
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
