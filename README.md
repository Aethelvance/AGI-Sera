<div align="center">

<img src="docs/assets/logo.svg" alt="AGI-Sera Logo" width="112" height="112" />

# AGI-Sera

**Zero-UI, Voice-First Multimodal 3D AI Presence**

No chat windows, no buttons, no persistent HUD. Pure full-duplex voice intelligence, live computer vision, 3D particle karaoke, and morphing 3D arcade mini-games orchestrated over Hexagonal Architecture and local CUDA inference.

![Go](https://img.shields.io/badge/Go-1.24-00ADD8?style=flat-square&logo=go&logoColor=white)
![React](https://img.shields.io/badge/React-19-20232A?style=flat-square&logo=react&logoColor=61DAFB)
![Three.js](https://img.shields.io/badge/Three.js-WebGL%20Shaders-000000?style=flat-square&logo=threedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Python](https://img.shields.io/badge/Python-CUDA%20Workers-3776AB?style=flat-square&logo=python&logoColor=white)
![Architecture](https://img.shields.io/badge/Architecture-Hexagonal%20%2B%20DDD-111827?style=flat-square)

<br />

<img src="docs/assets/boot-cinematic.png" alt="AGI-Sera 3D Particle Boot Cinematic" width="100%" />

</div>

---

## Table of Contents

1. [Overview](#1-overview)
2. [Visual Showcase](#2-visual-showcase)
3. [Core Capabilities](#3-core-capabilities)
4. [Autonomous Voice Tooling](#4-autonomous-voice-tooling)
5. [System Architecture](#5-system-architecture)
6. [Technology Stack and Model Inventory](#6-technology-stack-and-model-inventory)
7. [Engineering Highlights](#7-engineering-highlights)
8. [Repository Structure](#8-repository-structure)
9. [Getting Started](#9-getting-started)
10. [Production Deployment and Security](#10-production-deployment-and-security)
11. [Development Workflow and Hidden Diagnostic Toggles](#11-development-workflow-and-hidden-diagnostic-toggles)
12. [Additional Documentation](#12-additional-documentation)

---

## 1. Overview

**AGI-Sera** is a self-hosted, **zero-interface, voice-first** multimodal AI presence engineered to feel alive in real time. Rather than relying on menus, sidebars, or conventional chat panes, Sera occupies a full-viewport (`100dvh`) `#000000` void rendered exclusively by custom GLSL shaders and an adaptive 3D particle swarm.

Every cognitive, vocal, musical, and interactive state is expressed directly through particle physics, geometry, and emissive light: stellar idle drift, electric-white thinking currents, crimson-ruby speech resonance, syllable-synced 3D karaoke typography, and three complete 14,000-particle 3D arcade games that materialize out of Sera's own swarm while she comments on the match in real time.

A Go 1.24 orchestrator coordinates full-duplex voice streaming, computer vision perception, LLM function calling, music playback, leaderboards, and OTP authentication over WebSockets and Server-Sent Events (SSE), backed by three persistent local CUDA microservices plus an on-demand studio vocal separation and phonetic alignment pipeline.

---

## 2. Visual Showcase

All runtime views below were captured directly from AGI-Sera with **zero HTML panels, menus, or buttons**—every lyric, ship, paddle, wall, heart, and score digit is rendered exclusively by the 3D particle swarm.

### 2.1 Conversational Presence

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/avatar-swarm.png" alt="AGI-Sera Idle Presence" width="100%" />
      <br />
      <sub><strong>Idle Presence</strong> — Stellar Simplex Noise drift in full-duplex listening mode.</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/avatar-speaking.png" alt="AGI-Sera Active Speech Resonance" width="100%" />
      <br />
      <sub><strong>Active Speech Resonance</strong> — Crimson-ruby (<code>#FF1F4B</code>) harmonic field modulated by live vocal bands.</sub>
    </td>
  </tr>
</table>

### 2.2 3D Particle Karaoke and Party Mode

When a track plays in Party Mode, the swarm transitions into a beat-reactive chromatic field while forming syllable-synchronized 3D karaoke lyrics in real-time depth space, with automatic vocal ducking whenever Sera speaks or listens.

<img src="docs/assets/karaoke-3d.png" alt="AGI-Sera 3D Particle Karaoke" width="100%" />

### 2.3 Morphing 3D Particle Arcade Games

On a single voice command, Sera's 14,000 particles seamlessly morph into playable, zero-allocation 3D arcade arenas controlled via touchless hand gestures (or keyboard fallback), complete with procedural Web Audio SFX, 3D particle scores/hearts, live voice commentary, and a persistent leaderboard.

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/game-space-shooter.png" alt="AGI-Sera Space Shooter 3D Particle Game" width="100%" />
      <br />
      <sub><strong>Space Shooter</strong> — Dual-hand cyan/emerald starships engaging Scout, Interceptor, and Cruiser waves.</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/game-neon-pong.png" alt="AGI-Sera Neon Pong 3D Particle Game" width="100%" />
      <br />
      <sub><strong>Neon Pong</strong> — Player vs. Sera AI paddles with a spinning spiral vortex ball and 40-segment comet trail.</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/assets/game-tank-1990.png" alt="AGI-Sera Tank 1990 3D Particle Game" width="100%" />
  <br />
  <sub><strong>Tank 1990</strong> — 13x9 destructible brick and steel particle fortress defending the golden base core against enemy tanks, with 3D particle powerups, hearts, and score digits.</sub>
</p>

### 2.4 Authorized Pre-Session Access Gate

Before entering the zero-interface canvas, production deployments are gated behind an authorized email allowlist and 6-digit SMTP OTP flow with signed `HttpOnly` cookies and per-IP sliding-window rate limiting.

<img src="docs/assets/auth-login.png" alt="AGI-Sera Authorized OTP Access Gate" width="100%" />

---

## 3. Core Capabilities

### 3.1 Zero-UI 3D Particle Choreography
- **Adaptive GPU Particle Tiers:** Dynamically scales between 10,000 and 26,000 particles (including a dedicated pure-GPU ambient nebula layer) based on client GPU tier and device pixel ratio.
- **Physics-Driven State Language:** Expresses every state without UI widgets: `idle` (stellar Simplex Noise drift), `thinking` (inward contraction with electric-white synaptic lightning arcs connecting 16 internal nodes), `speaking` (crimson-ruby concentric acoustic ripples driven by live vocal frequency bands), `music_mode` (beat-reactive spectrum and 3D particle karaoke), and interactive 3D arcade morphing.
- **Zero-Button Boot Sequence:** Automatically executes a 5.55-second 3D particle title formation (`AGI SERA`) with a procedural Web Audio score and hands off smoothly into an improvised spoken greeting with live microphone capture.

### 3.2 Full-Duplex Voice Intelligence and Voice Imitation
- **Low-Latency Streaming STT:** Browser `AudioWorklet` streams 16 kHz PCM frames over WebSocket to `Silero VAD` and `faster-whisper (large-v3-turbo)` running locally on CUDA.
- **Semantic Turn-Taking and Barge-In:** Integrates **JEV System One** (typed probabilistic judge) to distinguish directed queries, unfinished pauses (`wait_more`), ambient chatter (`ignore`), and intentional user interruptions (`interrupt_and_respond`).
- **Expressive Local Neural TTS and Cloning:** Streams synthesized speech chunks in real time using `Qwen3-TTS-12Hz-0.6B-Base` (`FasterQwen3TTS`), supporting curated reference voices plus on-the-fly zero-shot session voice imitation directly from the user's microphone.

### 3.3 Live Multimodal Vision and Touchless Gestures
- **Client-Side 30-60 FPS Hand Control:** Browser-side `@mediapipe/tasks-vision` powers touchless 3D camera orbit, zoom (pinch and V-sign gestures), DJ track switching, and dual-hand arcade gameplay directly in the void.
- **Server-Side Scene Perception:** Local CUDA vision microservice combines MediaPipe Face/Hand Landmarkers, `YOLOE-11s-seg` (with `YOLO-World v2-s` fallback), CIELAB clothing color analysis, and temporal stabilization so Sera naturally perceives gaze, expression, attire, eyewear, and held objects.

### 3.4 Voice-Driven Music Engine and 3D Particle Karaoke
- **Hybrid Music Catalog:** Combines Sera's autonomous YouTube downloader (`yt-dlp`) with an optional read-only SQLite karaoke catalog (950+ syllable-synced tracks), cached track vibe profiles, artist radio queues, and DJ set curation.
- **3D Particle Karaoke and Auto-Ducking:** Renders live syllable-synced lyrics and volume/DJ indicators strictly in 3D particles, while smoothly ducking background music gain whenever Sera speaks or listens.
- **Zero-Idle-VRAM Studio Aligner:** On-demand Python pipeline isolates vocal stems via `HTDemucs` and executes phonetic forced alignment via `torchaudio MMS-FA` (CTC Viterbi, ~20 ms accuracy, with `faster-whisper` fallback on non-Latin scripts), releasing 100% of GPU VRAM immediately upon completion.

### 3.5 Three Morphing 3D Particle Arcade Games
- **Space Shooter (`space_shooter`):** Dual-hand or keyboard-controlled twin starships battling progressive waves of Scout, Interceptor, and Cruiser blueprints.
- **Neon Pong (`neon_pong`):** Competitive rally against Sera's adaptive AI paddle with curved arena rails, 40-segment comet ball trail, and shield bursts.
- **Tank 1990 (`tank_1990`):** Classic Battle City-inspired 13x9 destructible brick/steel maze defending a glowing golden core against multi-tier enemy tanks with powerups, 3D particle hearts, and floating 3D score digits.
- **Persistent Leaderboard and Live Commentary:** Scores persist per game via the Go leaderboard bounded context, and Sera reacts verbally to waves, damage, victories, and high-score records.

---

## 4. Autonomous Voice Tooling

Sera's LLM orchestrator invokes domain actions autonomously during conversation through the backend tool registry (`backend/internal/tools/registry.go`):

| Tool | Capability |
| :--- | :--- |
| `start_swarm_game` | Morphs the 14,000-particle swarm into `space_shooter`, `neon_pong`, or `tank_1990` |
| `stop_swarm_game` | Dissolves an active game arena smoothly back into Sera's synaptic cloud |
| `get_leaderboard` | Queries top scores and player rankings per arcade game |
| `play_music` | Searches local catalog or downloads via `yt-dlp` and enters ambient or Party Karaoke mode |
| `curate_dj_set` | Builds multi-track vibe-matched playlists from cached audio mood profiles |
| `control_music` | Handles play, pause, skip, previous, repeat, volume, headphones mode, and Party Mode transitions |
| `list_music` | Inspects available ambient and karaoke tracks in the local library |
| `control_camera` | Enables or disables live visual perception on voice request |
| `start_voice_imitation` | Captures a short live microphone sample and clones a temporary session voice in Qwen3-TTS |
| `reset_voice` | Restores Sera's default neural voice profile |

---

## 5. System Architecture

```mermaid
flowchart TB
    subgraph Client["Zero-UI Browser / PWA Client (React 19 + Three.js + WebGL)"]
        UI["3D Synaptic Particle Engine, Karaoke & Arcade Morphs"]
        AW["AudioWorklet (16 kHz PCM + Hardware AEC)"]
        MP["MediaPipe Tasks Vision (Touchless Hand Gestures)"]
    end

    subgraph Edge["Network Edge"]
        CF["Cloudflare Tunnel (HTTPS / WSS)"]
    end

    subgraph Core["Go 1.24 Orchestrator (127.0.0.1:8787)"]
        HTTP["HTTP / SSE / WebSocket Adapter + Static SPA"]
        AUTH["OTP Auth & Sliding-Window IP Rate Limiter"]
        CONV["Conversation, Mood Engine & Voice Tool Registry"]
        GATE["Turn-Taking Gate (JEV System One / Heuristic)"]
        MUSIC["Music Catalog, yt-dlp, Vibe & Leaderboard Engines"]
    end

    subgraph GPU["Local CUDA Microservices (127.0.0.1)"]
        STT["STT Worker (:8004)\nSilero VAD + faster-whisper large-v3-turbo"]
        TTS["TTS Worker (:8002)\nQwen3-TTS-12Hz-0.6B-Base"]
        VIS["Vision Worker (:8003)\nYOLOE-11s-seg + MediaPipe + CIELAB"]
        ALIGN["On-Demand Studio Aligner\nHTDemucs + MMS-FA (0 MiB idle VRAM)"]
    end

    subgraph External["External APIs"]
        LLM["OpenRouter LLM"]
        JEV["JEV System One Judge"]
        SMTP["SMTP TLS Mailer (OTP)"]
        WX["Open-Meteo Weather API"]
    end

    UI <-->|"HTTPS / SSE / WSS"| CF
    AW -->|"PCM Stream"| CF
    MP -->|"Live Frames"| CF
    CF -->|"Loopback Only"| HTTP

    HTTP --> AUTH
    HTTP --> CONV
    HTTP --> GATE
    HTTP --> MUSIC

    GATE <--> STT
    GATE <--> JEV
    CONV <--> LLM
    CONV <--> TTS
    CONV <--> VIS
    CONV --> WX
    AUTH --> SMTP
    MUSIC -.->|"Ephemeral Subprocess"| ALIGN
```

---

## 6. Technology Stack and Model Inventory

| Subsystem | Technology / Model | Architecture Class | Runtime / Port |
| :--- | :--- | :--- | :--- |
| **3D Engine and Shaders** | Three.js 0.187, React Three Fiber 9, custom GLSL, Postprocessing Bloom | Real-time WebGL particle simulation + Simplex noise | Browser GPU |
| **Frontend Runtime** | React 19, TypeScript, Vite 8, Tailwind CSS 4, Zustand 5 | Zero-UI SPA / Progressive Web App (PWA) | Served statically by Go |
| **Core Backend** | Go 1.24, `coder/websocket`, `net/http` | Hexagonal Architecture + DDD orchestrator | `127.0.0.1:8787` |
| **LLM Reasoning** | OpenRouter API (default `openai/gpt-6-luna`) | Frontier autoregressive Transformer (streaming SSE + tools) | Cloud HTTPS |
| **Turn-Taking Judge** | JEV System One (TypeSafe) + local fallback heuristics | Calibrated probabilistic verdict classifier | Cloud HTTPS / Local |
| **Speech-to-Text (STT)** | `faster-whisper` (`large-v3-turbo`) + `Silero VAD` | Encoder-Decoder Transformer (CTranslate2) + RNN/CNN VAD | Local CUDA (`127.0.0.1:8004`) |
| **Text-to-Speech (TTS)** | `Qwen/Qwen3-TTS-12Hz-0.6B-Base` (`FasterQwen3TTS`) | 12 Hz discrete acoustic tokenizer + autoregressive LM | Local CUDA (`127.0.0.1:8002`) |
| **Computer Vision** | `YOLOE-11s-seg`, MediaPipe Face/Hand Landmarker, CIELAB analyzer | Open-vocabulary CNN segmentation + landmark regression | Local CUDA (`127.0.0.1:8003`) |
| **Studio Karaoke Aligner** | `HTDemucs` + `torchaudio MMS-FA` + `faster-whisper` fallback | Hybrid Transformer/U-Net stem separator + CTC Viterbi aligner | On-demand subprocess (0 MiB idle) |
| **Edge Ingress** | Cloudflare Tunnel (`cloudflared`) + `systemd --user` | Zero-open-port reverse tunnel | Local daemon |

---

## 7. Engineering Highlights

### Acoustic Self-Hearing and Echo Prevention
In full-duplex open-speaker rooms, a voice-first AI risks transcribing its own synthesized voice or playing music. AGI-Sera prevents feedback loops across three coordinated layers:
1. Browser-side hardware Acoustic Echo Cancellation (AEC) and noise suppression inside the `AudioWorklet` capture pipeline.
2. Backend vocal-state tracking and echo-overlap filtering while Sera synthesizes speech or plays music.
3. JEV System One semantic gating that maintains 100% output volume until a genuine human interruption is verified, eliminating false pauses from room noise or karaoke vocals.

### Zero-Allocation 14,000-Particle Partitioning
All three arcade engines (`SwarmGameEngine`, `NeonPongEngine`, `TankSurvivalEngine`) pre-partition fixed index slices across a shared 14,000-particle `Float32Array` buffer (player entities, enemy blueprints, projectiles, destructible walls, explosions, hearts, and 3D score digits), eliminating per-frame GC stalls and enabling fluid transitions directly from and back to Sera's synaptic cloud.

### Memory and VRAM Stability for 24/7 Operation
- All three persistent CUDA workers (`Qwen3-TTS`, `faster-whisper`, `YOLOE/MediaPipe`) hold flat VRAM footprints (~5.1 GiB combined on an RTX 4070 12 GB) over continuous multi-hour uptime.
- Heavy vocal separation (`HTDemucs`) and forced phonetic alignment (`MMS-FA`) execute strictly inside ephemeral subprocesses with `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True`, releasing 100% of VRAM on exit.
- Bounded in-memory structures (including a 4,096-IP cap on auth rate limiters and deterministic short-term memory resets on boot greetings) prevent heap growth and cross-session state leaks.

---

## 8. Repository Structure

Both `backend/` and `frontend/` enforce **Hexagonal Architecture (Ports and Adapters)** combined with **Domain-Driven Design (DDD)**. Dependencies point strictly inward:

```text
infrastructure (adapters) --> application (use cases) --> domain (core model)
```

```text
AGI-Sera/
├── AGENTS.md                       # Architectural rules, DDD boundaries, commit standards
├── DESIGN.md                       # Visual direction, void palette tokens, particle choreography
├── Branding/
│   └── isotipo.svg                 # Master vector brand glyph
├── docs/
│   └── assets/                     # README logo and verified zero-UI screenshots
├── backend/
│   ├── cmd/server/                 # Application composition root and HTTP server entrypoint
│   ├── internal/
│   │   ├── auth/                   # Authorized email OTP authentication & HMAC sessions
│   │   ├── conversation/           # Chat orchestration, mood engine, HTTP/WS/SSE adapters, security
│   │   ├── leaderboard/            # Persistent arcade high-score storage & ranking
│   │   ├── music/                  # Music catalog, yt-dlp downloader, lyrics, vibe profiles
│   │   ├── perception/             # Vision frame ingestion and scene stabilization client
│   │   ├── tools/                  # Autonomous LLM voice tool registry (10 tools)
│   │   └── turngate/               # Full-duplex turn-taking & JEV System One integration
│   ├── workers/
│   │   ├── qwen_tts/               # Streaming Qwen3-TTS FastAPI CUDA worker (:8002)
│   │   ├── vision/                 # YOLOE-11s-seg + MediaPipe FastAPI CUDA worker (:8003)
│   │   ├── stt/                    # Silero VAD + faster-whisper FastAPI CUDA worker (:8004)
│   │   ├── lyrics_aligner/         # On-demand HTDemucs + MMS-FA studio karaoke aligner
│   │   └── kokoro/                 # Legacy lightweight TTS worker fallback
│   └── .env.example                # Complete environment configuration template
└── frontend/
    ├── public/                     # PWA manifest, service worker, icons, favicon
    └── src/
        ├── App.tsx                 # Full-viewport zero-UI composition root
        └── modules/
            ├── auth/               # Session state and pre-session OTP gate
            ├── avatar/             # Three.js canvas, state store, hidden diagnostic toggles
            ├── game/               # Space Shooter, Neon Pong, Tank 1990 & 3D score/heart clouds
            ├── music/              # Web Audio engine, auto-ducking, 3D particle karaoke engine
            ├── particles/          # GLSL shaders, boot cinematic engine, particle choreography
            ├── pwa/                # Wake Lock API hook, isotipo mark, boot director
            ├── vision/             # Client MediaPipe hand gestures and perception stream
            └── voice/              # AudioWorklet capture and WebSocket voice session store
```

---

## 9. Getting Started

### Prerequisites

- **Go** `1.24+`
- **Node.js** `20+` and `npm`
- **Python** `3.11+` and [`uv`](https://docs.astral.sh/uv/) (for local AI workers)
- **NVIDIA GPU with CUDA** (12 GB VRAM recommended for running all three persistent workers simultaneously)
- **`ffmpeg`** and **`yt-dlp`** on `PATH` (for music downloading and audio conversion)
- **OpenRouter API Key** (required for LLM orchestration)

### 9.1 Configure Environment

```bash
cp backend/.env.example backend/.env
```

Edit `backend/.env` and set at minimum `OPENROUTER_API_KEY`. Leave `AUTH_ALLOWED_EMAILS` blank for open local development, or populate a comma-separated list of authorized emails together with SMTP credentials to enable OTP authentication.

### 9.2 Start Local AI Workers

Each worker manages its own isolated virtual environment via `uv`:

```bash
# Terminal 1 - Qwen3-TTS Worker (:8002)
cd backend/workers/qwen_tts && uv sync && uv run python server.py

# Terminal 2 - Vision Perception Worker (:8003)
cd backend/workers/vision && uv sync && uv run python server.py

# Terminal 3 - Faster-Whisper + Silero VAD STT Worker (:8004)
cd backend/workers/stt && uv sync && uv run python server.py
```

Optional studio karaoke aligner environment (runs on demand, zero idle VRAM):

```bash
cd backend/workers/lyrics_aligner && uv sync
```

### 9.3 Build Frontend and Run Go Backend

```bash
# Build production frontend bundle (served directly by Go from ../frontend/dist)
cd frontend
npm install
npm run build

# Compile and run Go backend on 127.0.0.1:8787
cd ../backend
go build -o bin/server ./cmd/server
./bin/server
```

Open `http://127.0.0.1:8787` in a WebGL2-capable browser.

For live frontend hot-reload during development:

```bash
cd frontend
npm run dev
```

---

## 10. Production Deployment and Security

AGI-Sera is engineered to run unattended 24/7 on a dedicated workstation behind a zero-open-port reverse tunnel:

- **Single-Port Loopback Architecture:** `BIND_HOST=127.0.0.1` ensures the Go server (`:8787`) and all Python AI workers (`:8002`, `:8003`, `:8004`) are never exposed directly to the LAN or public internet. Only `cloudflared` bridges external HTTPS/WSS traffic to `http://127.0.0.1:8787`.
- **Static Production Serving:** The Vite dev server is never exposed in production. Go serves `frontend/dist` directly with dotfile blocking (`/.env`, `/.git`), path-traversal protection, `Cache-Control: no-cache` on `index.html`, and `Cache-Control: public, max-age=31536000, immutable` on hashed assets.
- **Hardened HTTP and WebSocket Layer:**
  - Enforces `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, and conditional `Strict-Transport-Security`.
  - Enforces bounded per-IP rate limiting on `/api/v1/auth/request-code` (6 requests / 10 min) and `/api/v1/auth/verify-code` (15 attempts / 10 min).
  - Enforces strict WebSocket `OriginPatterns` on `/api/v1/voice/ws` to prevent Cross-Site WebSocket Hijacking (CSWSH).
  - Minimizes unauthenticated external `GET /health` responses to `{"status":"ok"}` while preserving full worker diagnostics on authenticated sessions and direct loopback probes.
- **Unattended Boot Persistence:** Managed via `systemd --user` (`sera.target` with `loginctl enable-linger`), automatically restarting workers on failure and inhibiting OS idle sleep while active.

```bash
# Start full production stack
systemctl --user start sera.target

# Stop all services (e.g., to reclaim 100% GPU VRAM)
systemctl --user stop sera.target

# Inspect unit status
systemctl --user list-units 'sera*'
```

---

## 11. Development Workflow and Hidden Diagnostic Toggles

### Verification Commands

```bash
# Frontend type-check, production build, lint, and tests
cd frontend
npm run build
npm run lint
npm run test

# Backend race-checked unit tests and binary build
cd backend
go test -race -count=1 ./...
go build -o bin/server ./cmd/server
```

### Hidden Developer and Fallback Keyboard Toggles

Normal operation is **100% zero-UI, voice-first, and gesture-driven** with no visible controls. For desktop debugging, calibration, or mic-free testing, the following hidden keyboard shortcuts are available:

| Key | Purpose |
| :--- | :--- |
| `C` | Reveal hidden text input fallback and live turn-gate diagnostics |
| `M` | Reveal hidden music and karaoke catalog inspector |
| `R` | Reveal hidden arcade leaderboard inspector |
| `V` | Toggle camera perception preview |
| `D` | Toggle Leva shader and particle calibration panel |
| `Esc` | Abort active 3D arcade game and return to synaptic cloud |

---

## 12. Additional Documentation

- [AGENTS.md](AGENTS.md) — Architectural dependency rules, Hexagonal/DDD conventions, and Conventional Commit guidelines.
- [DESIGN.md](DESIGN.md) — Visual direction, dark-void palette tokens, and 3D particle choreography specification.
