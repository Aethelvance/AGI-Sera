<div align="center">

<img src="docs/assets/logo.svg" alt="AGI-Sera Logo" width="112" height="112" />

# AGI-Sera

**Zero-UI, Voice-First Multimodal 3D AI Presence**

No chat windows, no menus, no persistent HUD. Pure full-duplex voice intelligence, real-time computer vision, AI-curated dual-deck DJ mixing with 3D particle karaoke & album art, and morphing 3D arcade games—built on Hexagonal Architecture (DDD) and local CUDA inference.

![Go](https://img.shields.io/badge/Go-1.24-00ADD8?style=flat-square&logo=go&logoColor=white)
![React](https://img.shields.io/badge/React-19-20232A?style=flat-square&logo=react&logoColor=61DAFB)
![Three.js](https://img.shields.io/badge/Three.js-0.187%20GLSL-000000?style=flat-square&logo=threedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Python](https://img.shields.io/badge/Python-CUDA%20Workers-3776AB?style=flat-square&logo=python&logoColor=white)
![Architecture](https://img.shields.io/badge/Architecture-Hexagonal%20%2B%20DDD-111827?style=flat-square)

<br />

<img src="docs/assets/boot-cinematic.png" alt="AGI-Sera 3D Particle Boot Cinematic" width="100%" />

</div>

---

## Table of Contents

1. [What Is AGI-Sera?](#1-what-is-agi-sera)
2. [Visual Showcase](#2-visual-showcase)
3. [System Architecture](#3-system-architecture)
4. [How Sera Combines, Curates, and Mixes Music](#4-how-sera-combines-curates-and-mixes-music)
5. [Technologies & How Every Subsystem Works](#5-technologies--how-every-subsystem-works)
   - [3D Particle Engine, Shaders & Holograms](#51-3d-particle-engine-shaders--holograms)
   - [Full-Duplex Voice Pipeline (STT, Turn-Taking & TTS)](#52-full-duplex-voice-pipeline-stt-turn-taking--tts)
   - [Live Zero-Shot Voice Cloning](#53-live-zero-shot-voice-cloning)
   - [TypeSafe JEV System One (3 Probabilistic Roles)](#54-typesafe-jev-system-one-3-probabilistic-roles)
   - [Computer Vision & Touchless Hand Gestures](#55-computer-vision--touchless-hand-gestures)
   - [Homeostatic Mood & Multimodal Emotion Fusion](#56-homeostatic-mood--multimodal-emotion-fusion)
   - [Morphing 3D Particle Arcade Games](#57-morphing-3d-particle-arcade-games)
6. [Autonomous Voice Tools](#6-autonomous-voice-tools)
7. [Technology Stack & Model Reference](#7-technology-stack--model-reference)
8. [Repository Layout](#8-repository-layout)
9. [Getting Started](#9-getting-started)
10. [Production Deployment, Security & Dev Toggles](#10-production-deployment-security--dev-toggles)

---

## 1. What Is AGI-Sera?

**AGI-Sera** is a self-hosted, voice-first AI presence that replaces conventional UI with a full-viewport (`100dvh`) `#000000` 3D void populated by **10,000 to 26,000 GPU-driven particles**.

Every state is expressed directly through particle physics, geometry, and emissive light:
- **Boot Cinematic (5.55 s):** Twin 3D galaxy spirals compress into an awakening 3D iris, explode into the volumetric `AGI SERA` title, and dissolve into a spoken greeting while silently warming the camera and mic.
- **Conversation:** Stellar-white Simplex noise drift (`idle`), inward contraction with electric-white lightning arcs across 16 internal synaptic nodes (`thinking`), and crimson-ruby `#FF1F4B` acoustic ripples modulated by live vocal bands (`speaking`).
- **AI DJ & Party Mode:** Semantic, lyric-aware DJ set curation, dual-deck Web Audio crossfading with Voice-Pocket EQ, 12,200-particle beat-dancing 3D album art, and syllable-synced 3D particle karaoke.
- **Touchless 3D Arcade:** One voice command morphs the swarm into playable 3D particle arenas (*Space Shooter*, *Neon Pong*, *Tank 1990*) controlled purely with hand gestures while Sera reacts verbally to the match.

A **Go 1.24** orchestrator coordinates WebSockets, SSE streaming, LLM tool execution, music curation, and OTP authentication, backed by **three persistent local CUDA microservices** (~5.1 GiB combined VRAM) plus an **on-demand studio vocal-alignment subprocess** (0 MiB idle VRAM).

---

## 2. Visual Showcase

Every screen below renders with **zero HTML panels, menus, or buttons**—lyrics, ships, paddles, brick walls, hearts, and score digits are formed entirely by the 3D particle swarm.

### Conversational Presence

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
      <sub><strong>Active Speech Resonance</strong> — Crimson-ruby (<code>#FF1F4B</code>) harmonic waves driven by live vocal bands.</sub>
    </td>
  </tr>
</table>

### 3D Particle Karaoke & Party Mode

<img src="docs/assets/karaoke-3d.png" alt="AGI-Sera 3D Particle Karaoke" width="100%" />

### Morphing 3D Particle Arcade Games

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/game-space-shooter.png" alt="Space Shooter 3D Particle Game" width="100%" />
      <br />
      <sub><strong>Space Shooter</strong> — Dual-hand pinch control piloting twin starships through progressive enemy waves.</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/game-neon-pong.png" alt="Neon Pong 3D Particle Game" width="100%" />
      <br />
      <sub><strong>Neon Pong</strong> — Single-hand rally against Sera's adaptive AI paddle with a 40-segment comet trail.</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/assets/game-tank-1990.png" alt="Tank 1990 3D Particle Game" width="100%" />
  <br />
  <sub><strong>Tank 1990</strong> — 13×9 destructible brick and steel particle fortress defending the golden base core, complete with 3D particle hearts, powerups, and floating score digits.</sub>
</p>

### Pre-Session Access Gate (Production)

<img src="docs/assets/auth-login.png" alt="AGI-Sera Authorized OTP Access Gate" width="100%" />

---

## 3. System Architecture

Both `backend/` and `frontend/` strictly follow **Hexagonal Architecture (Ports & Adapters) + Domain-Driven Design (DDD)**—dependencies always point inward (`infrastructure → application → domain`), keeping domain logic free of frameworks, HTTP clients, and rendering libraries.

```mermaid
flowchart TB
    subgraph Client["Zero-UI Browser / PWA (React 19 + Three.js + WebGL2)"]
        SWARM["3D Particle Engine\n(Swarm, Holograms, Karaoke, Album Art, Arcade)"]
        AUDIO["Web Audio Engine\n(Dual-Deck Mixer + Voice-Pocket EQ + 16 kHz AudioWorklet)"]
        MP["MediaPipe Tasks Vision\n(30-60 FPS Hand Gestures + 8 Hz Face Blendshapes)"]
    end

    subgraph Edge["Network Edge"]
        CF["Cloudflare Tunnel (HTTPS / WSS)"]
    end

    subgraph Core["Go 1.24 Orchestrator (127.0.0.1:8787)"]
        HTTP["HTTP / SSE / WS Adapter + Hardened Static SPA"]
        CONV["Conversation, SentenceBuffer & 5-Axis Mood Engine"]
        GATE["Turn-Taking Gate & Intent Router"]
        MUSIC["Music Service, Vibe Indexer, yt-dlp & SQLite Catalog"]
        AUTH["Allowlist Email OTP Auth & IP Rate Limiter"]
    end

    subgraph GPU["Local CUDA Microservices (127.0.0.1)"]
        STT["STT Worker (:8004)\nSilero VAD v6 + faster-whisper large-v3-turbo + Prosody"]
        TTS["TTS Worker (:8002)\nFasterQwen3TTS (Qwen3-TTS-12Hz-0.6B-Base)"]
        VIS["Vision Worker (:8003)\nYOLOE-26l-seg + SegFormer-b2 + ViT Gender + MediaPipe"]
        ALIGN["On-Demand Studio Aligner\nHTDemucs / BS-RoFormer + MMS-FA (0 MiB idle VRAM)"]
    end

    subgraph External["External APIs"]
        LLM["OpenRouter LLM (Streaming SSE + Tools)"]
        JEV["TypeSafe JEV System One (Probabilistic Judge)"]
        SMTP["SMTP TLS Mailer"]
        WX["Open-Meteo Weather API"]
    end

    SWARM <-->|"HTTPS / SSE"| CF
    AUDIO <-->|"WSS PCM / Audio"| CF
    MP -->|"JPEG Frames"| CF
    CF -->|"Loopback Only"| HTTP

    HTTP --> AUTH & CONV & GATE & MUSIC
    GATE <--> STT & JEV
    CONV <--> LLM & TTS & VIS & JEV
    CONV --> WX
    AUTH --> SMTP
    MUSIC <--> JEV & LLM
    MUSIC -.->|"Ephemeral Subprocess"| ALIGN
```

---

## 4. How Sera Combines, Curates, and Mixes Music

Sera's music system is built to behave like a real, reactive DJ rather than a static shuffle player. It spans **catalog resolution**, **lyric-aware semantic playlist curation**, **real-time dual-deck Web Audio mixing**, **autonomous DJ transitions**, **studio-grade karaoke alignment**, and **3D audio-reactive visuals**.

### 4.1 Hybrid Local Catalog & Phonetic Search

Sera merges two local libraries seamlessly behind a single domain interface:
1. **Autonomous `yt-dlp` Downloads (`data/music/sera_downloads`):** When a requested song is not cached locally, Sera searches YouTube (preferring `- Topic` studio masters and `Official Audio` while penalizing music-video intros, covers, Shorts, and hard-rejecting livestreams or anything over 10 minutes), downloads the best audio stream, and normalizes it via `ffmpeg` (`loudnorm=I=-16:TP=-1.5:LRA=11`, 192 kbps AAC `.m4a` with `+faststart`) so every song sits at a uniform volume for clean voice ducking.
2. **Read-Only SpotifyUltimate Catalog (`data/music/spotify_catalog`):** Optional local SQLite catalog (950+ tracks with pre-aligned syllable karaoke) mounted via strict read-only URI queries (`mode=ro`, zero CGO, zero WAL lock risk).

**Smart Fuzzy & Phonetic Matching:** Spoken queries are normalized (stripping accents and `[Official Video]`/`feat.` noise) and matched using a Spanish/English phonetic key (`qu/c/k`, `v/b`, `z/ce/ci/s`, `ll/y`, silent `h`) plus Levenshtein similarity. Asking for *"clona de karol g"* resolves to *QLONA* in `<10 ms`, while enforcing title-token hits so *"TQG de Karol G"* never falsely matches another Karol G track.

---

### 4.2 How Sera Builds Coherent Music Combinations (4-Stage AI DJ Pipeline)

When you ask Sera for a vibe, emotion, or scenario (*"corazón roto"*, *"perreo nocturno"*, *"manejar de noche"*, *"pon 15 temas chill arrancando con De La Rose"*), or when she pivots vibes autonomously in Party Mode, she runs a **4-stage combination pipeline**:

```mermaid
flowchart LR
    A["1. Offline Vibe Index\n(OpenRouter -> vibes_cache.json)\nTitle + Artist + Lyric Snippet\n-> Macro-Vibe, Energy 1-5, 4-6 Moods"]
    B["2. Local Pre-Filter (<1 ms)\nSelectTopMoodCandidates\nFuzzy tags + Energy + Lyrics + Jitter\n-> Top 36 Unique Tracks"]
    C["3. Lyric-Aware Rerank (~600 ms)\nTypeSafe JEV System One\n2 parallel batches of <=18 tracks\nwith real lyric excerpts -> noul [0..1]"]
    D["4. Diverse Set Assembly\nOrderDiverseSet\nPin Lead Artist #1 + Artist Diversity\n-> 5 to 20 Track Queue"]

    A --> B --> C --> D
```

1. **Offline Semantic Vibe Indexing (`OpenRouterVibeClassifier` -> `vibes_cache.json`):**
   - Every track in the library is classified in parallel batches of 25 using not just its title and artist, but also an **actual lyric excerpt** (`ExtractLyricSnippet`: up to 4 opening lines + 3 mid-song lines, max 240 chars).
   - Each track gets a cached profile with:
     - **Macro-vibe slug** (1 of 8): `urbano_perreo`, `pop_dance`, `indie_etereo`, `rock_espanol`, `electronica_edm`, `chill_melancolico`, `nostalgia_clasicos`, `epico_anime`.
     - **Energy** (`1` very soft to `5` explosive) and **Language** (`es`, `en`, `other`).
     - **4–6 free-form semantic mood/situation tags** (e.g., `"despecho"`, `"manejar de noche"`, `"gym"`, `"euforico"`, `"balada"`).
2. **Sub-Millisecond Local Pre-Filtering (`SelectTopMoodCandidates`):**
   - The LLM translates the user's request into open-ended `MoodCurateCriteria` (`mood_label`, 4–6 semantic `keywords`, optional macro `vibe`, `energy_min/max`, `language`, `exclude_vibe`, `lead_artist`, `set_size` 5–20).
   - Go scores every track in `<1 ms` combining macro-vibe affinity (`+3.2`), exact/substring mood-phrase hits (`+2.4` each), fuzzy keyword coverage (`+3.8`), energy distance bonus/penalty, karaoke availability bonus (`+0.65`), and light stochastic jitter (`0..0.45`) so repeated sets stay fresh. Identical titles are deduplicated and capped to a **top-36 candidate pool** (always injecting the requested `lead_artist` if present).
3. **Lyric-Aware Calibrated Reranking (`JEVVibeReranker`):**
   - Each of the <=36 candidates is enriched with its real local lyric snippet (`<4 ms` SSD reads) and dispatched in **<=2 parallel HTTP batches of <=18 tracks** to **TypeSafe JEV System One** (~600 ms total wall clock).
   - JEV returns a calibrated probability (`noul` in `[0..1]`) judging whether each song's **actual lyrics, energy, and mood** genuinely fit the requested set.
   - Candidates pass a strict gate (`>= 0.55`, relaxing to `>= 0.40` if fewer than 4 pass), preserve any pinned `lead_artist`, and sort by `0.80 × JEVScore + 0.20 × min(1.0, LocalScore / 10.0)`.
4. **Diverse Set Sequencing (`OrderDiverseSet`):**
   - Places the requested `lead_artist` at **track #1** when specified.
   - **Pass 1** enforces at most **1 track per artist** for maximum variety; **Pass 2** gradually relaxes to 2–4 tracks per artist for longer 10–20 song sessions while preventing duplicate song titles.

---

### 4.3 Real-Time Dual-Deck Web Audio Mixing (`WebAudioMusicEngine`)

In the browser, music plays through a custom **dual-deck Web Audio API DSP graph**:

```text
Deck A (HTMLAudioElement) ─▶ MediaElementSource ─▶ Deck A Gain ─┐
                                                                 ├─▶ Voice-Pocket EQ (-7.5 dB @ 1.4 kHz, Q=0.9)
Deck B (HTMLAudioElement) ─▶ MediaElementSource ─▶ Deck B Gain ─┘         │
                                                                           ▼
                                                        Master Gain (Auto-Ducking + 200% Party Boost)
                                                                           │
                                                                           ▼
                                                        Soft Limiter (DynamicsCompressor -2 dB, 12:1)
                                                                           │
                                                                           ▼
                                                        256-bin FFT Analyser (60 FPS -> 3D Swarm) ─▶ Speakers
```

- **2.1-Second Dual-Deck Crossfades:** Skipping tracks, finishing a song, or accepting a Sera DJ handoff linearly ramps the outgoing deck down while bringing the incoming deck up over `2.1 s`. When Sera introduces a new track verbally during Party Mode, the crossfade waits for her last spoken word and drops cleanly right on cue.
- **Voice-Pocket EQ & Auto-Ducking:** Whenever Sera speaks, the user speaks, or the DJ Booth is open, the mixer ramps gain down (180 ms attack / 850 ms release) and scoops **-7.5 dB at 1.4 kHz** (`Q = 0.9`). This carves an acoustic pocket for human speech intelligibility while preserving warm sub-bass underneath.
- **200% Party Boost + Soft Limiter:** In Party Mode, the air volume fader scales gain up to `2.0x` (`+6 dB`), protected from digital clipping by a transparent `DynamicsCompressorNode` (`threshold: -2 dB`, `knee: 6 dB`, `ratio: 12:1`).
- **60 FPS 3-Band FFT Bridge:** The `AnalyserNode` (`fftSize = 256`) computes normalized **Bass**, **Mid**, **Treble**, and **RMS** every animation frame to drive particle choreography, beat ripples, and album-art dancing.
- **Native Lock-Screen Controls:** Integrates the browser **Media Session API** (`play`, `pause`, `nexttrack`, `previoustrack`) for PWA mobile control.

### 4.4 Autonomous Live DJ Loop & Hands-Free Booth

During Party Mode (`music_mode`), Sera runs an autonomous DJ state machine:
- **Periodic Vibe Pivots (`dj_banter`):** After a curated set finishes or every 3–5 tracks (90 s minimum cooldown), Sera checks available macro-vibe buckets excluding the current/skipped vibes, drops a brief natural comment, and calls `curate_dj_set` to transition smoothly into a fresh local vibe.
- **Skip Rescue (`dj_skip_rescue`):** Skipping 2+ tracks within 25 seconds signals that the current mood isn't landing; Sera steps in automatically to pivot vibes without repeating skipped songs.
- **Hands-Free DJ Booth (`🤘 Rock Horns + ✋ Open Palm` for 0.35 s):** Summons Sera on demand during loud music. She plays a chime, ducks the music, pre-warms the mic silently while asking *"what do you want to hear?"*, then opens **Direct Booth Mode** (bypassing JEV turn-gate friction with a 10 s silence timeout) so you can request any song, artist, or mood and immediately drop back into the party.

> **Curated Stem-Level Transition Blueprints (Saved Roadmap):** `backend/data/music/custom_transitions.json` stores 6 hand-crafted, beat-matched, Camelot-key-aligned **4-to-16-bar DJ transition schemas** (e.g., *Felices los 4 → Con Calma*, *Moscow Mule → Gata Only*, *QLONA → La Bebe*, *BABY HELLO → Bailando por Ahí*) defining bar-synced bass swaps, HPF/LPF filter sweeps, vocal-cut echo tails, and looped `HTDemucs` drum rides. These schemas are preserved for upcoming stem-aware `WebAudioMusicEngine` integration and are not yet active in live playback.

---

### 4.5 Multi-Source Lyrics & On-Demand Studio Karaoke Aligner

When a newly downloaded track lacks cached lyrics, the backend executes a layered alignment pipeline without delaying playback:
1. **4-Provider Consensus Fan-Out (~0.5–1.1 s, 0% GPU):** Queries **LRCLIB**, **NetEase**, **Kugou**, and **Genius** in parallel and clusters results by content-word Jaccard similarity (`>= 0.42`) so agreeing sources outvote homonyms or covers.
2. **Audio-Verified Web Rescue:** If YouTube upload noise (AMV, Nightcore, channel names) breaks metadata search, Sera samples real vocals via Whisper and verifies web lyrics candidates phonetically against the actual sung audio.
3. **On-Demand Studio Aligner (`backend/workers/lyrics_aligner/aligner.py`, 0 MiB idle VRAM):** Runs in an ephemeral Python subprocess (`PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True`):
   - Isolates a 16 kHz mono vocal stem using **`HTDemucs`** (with **`BS-RoFormer`** fallback) and immediately frees separator VRAM.
   - Runs a **vocal-to-mix RMS instrumental gate** to reject pure instrumentals before alignment, eliminating ghost lyrics.
   - Aligns Latin-script lyrics with **`torchaudio MMS-FA`** (CTC Viterbi forced alignment + vocal RMS edge refinement, ~20 ms word/syllable precision), or falls back to **`faster-whisper`** strictly on the isolated vocal stem for non-Latin scripts / missing web lyrics—releasing 100% of VRAM on exit.
4. **Live Fallback Calibration:** If the studio aligner is not installed, the STT worker runs fast 2–3 window bigram-offset LRC calibration (shifting constant YouTube video intro delays) or streams progressive 30 s alignment chunks live into 3D Karaoke.

---

### 4.6 3D Particle Album Art & 3D Particle Karaoke

- **3D Particle Album Art (`ParticleAlbumArtEngine`):** Go extracts embedded cover art directly from `.m4a` ISO-BMFF `covr` atoms in `<1 ms` (zero subprocesses, singleflight + 64-entry LRU cache, `ffmpeg` fallback for MP3/FLAC). On the client, the cover is importance-sampled at `224×224` using luminance, **Sobel edge detection**, and saturation—concentrating **12,200 sculpted particles** on logos, faces, and contours with a 2-pass sculptural Z-depth relief and 95th-percentile adaptive exposure lift. Kick-transient detection launches up to **3 simultaneous radial beat ripples** while spring-damper physics make the 3D artwork nod, roll, and sway on beat, automatically extracting a 2-color dominant palette for the surrounding Party Aurora nebula.
- **3D Particle Karaoke (`ParticleKaraokeEngine`):** Uses a **Hybrid Liquid-Morph + Apple Music 3D Ascent** partition across the same 14,000-particle buffer:
  - `7,800` contour-weighted particles render the active verse with balanced multi-row wrapping and real-time syllable color sweep.
  - `1,800` particles carry the finished line upward as dissolving neon stardust (`0.88 s`).
  - `2,400` particles preview the upcoming verse below and physically ascend into center stage on promotion.
  - During intros, outros, and instrumental breaks (`>= 4.5 s`), particles morph directly between **Album Art ↔ Karaoke ↔ 3D Holograms** along camera-right coordinates with zero bounce back to the cloud.

---

## 5. Technologies & How Every Subsystem Works

### 5.1 3D Particle Engine, Shaders & Holograms

- **Stack:** Three.js `0.187`, React Three Fiber `9`, `@react-three/drei`, `@react-three/postprocessing` (Bloom), `vite-plugin-glsl`, `maath` damped interpolation, Zustand `5` (read via `getState()` inside `useFrame` with zero React re-renders).
- **Zero-Allocation Architecture:** All interactive visualizers (Boot Cinematic, Synaptic Swarm, 3D Holograms, Karaoke, Album Art, and all 3 Arcade Games) write into shared pre-allocated `Float32Array` GPU attributes (`aGamePos`, `aGameColor`, `aGameMeta`), avoiding per-frame garbage collection stalls.
- **Custom GLSL Shaders (`frontend/src/modules/avatar/infrastructure/three/shaders/`):**
  - `synapticSwarm.vert/.frag`: 3D Simplex noise drift, vocal-band concentric acoustic waves, phase follow-through, thinking contraction, and seamless GPU morph blending.
  - `synapticArcs.vert/.frag`: Dynamic lightning ribbons connecting up to 16 internal neural nodes in chains (`A → B → C`) during `thinking`.
  - `ambientNebula.vert/.frag`: Pure-GPU background nebula layer (`+6,000` particles on High, `+12,000` on Ultra—up to **26,000 total particles** at 0% CPU cost).
- **Adaptive 4-Tier GPU Profiling (`GraphicsQualityProfile.ts`):** Probes WebGL renderer string, mobile/pointer class, CPU cores, and device memory to pick `ultra` (26k + Bloom), `high` (20k + Bloom), `balanced` (14k, shader halo boost, no Bloom), or `low` (~10k uniform sample), plus automatic aspect-ratio camera scaling for ultrawide monitors, 4:3 projectors, and portrait phones.
- **Zero-Shuffle 3D Particle Holograms (`ParticleHologramEngine.ts`):** Parametric fixed-slot particle geometry renders in-world Volume Meters (`8%–200%`), Skip icons (`▶▶` / `◀◀`), Download progress rings, speech-synced Leaderboards, and 7-second Voice Cloning countdown rings without scrambling particles during rapid movement.

---

### 5.2 Full-Duplex Voice Pipeline (STT, Turn-Taking & TTS)

1. **Mic Capture (`BrowserPcmMicAdapter`):** Uses browser `getUserMedia` with hardware **Acoustic Echo Cancellation (AEC)**, noise suppression, and auto-gain control. An inline `AudioWorklet` downsamples audio to **16 kHz PCM16** in exact **512-sample (32 ms)** frames matching Silero VAD v6, streaming binary frames over `/api/v1/voice/ws` (`coder/websocket`).
2. **Streaming Speech-to-Text (`backend/workers/stt/server.py`, `:8004`):**
   - **Silero VAD v6** tracks speech onset/offset with hysteresis (`0.32` / `0.24`), a **24-frame (768 ms) pre-roll ring buffer** (so opening syllables are never clipped), and `768 ms` end-of-utterance silence detection.
   - **`faster-whisper` (`large-v3-turbo`, CTranslate2 `int8` on CUDA)** transcribes with curated **CTranslate2 `hotwords`** (artists, genres, games, "Sera") instead of `initial_prompt`—eliminating prompt-leak hallucinations during pauses.
   - **Real-Time CPU Vocal Prosody (`<3 ms`):** Extracts session-relative RMS energy (dBFS), autocorrelation F0 pitch mean/std/CV (`80–340 Hz`), speaking pace (words/sec), and vocal tone (`tenso`, `expresivo`, `plano`, `normal`).
3. **Echo Prevention & Turn Gating (`backend/internal/turngate/`):**
   - Deterministic code vetoes filter known Whisper subtitle hallucinations, single-word noise while Sera speaks, and **assistant echo overlap** (`>= 55%` normalized token overlap against Sera's recent spoken utterances).
   - Valid transcripts are evaluated by **TypeSafe JEV System One** (see Section 5.4), keeping Sera at **100% speaker volume** until a genuine human interruption (`interrupt_and_respond`) is confirmed.
4. **Low-Latency LLM → TTS Streaming (`AskSeraUseCase` + `qwen_tts` `:8002`):**
   - OpenRouter streams tokens over SSE into `SentenceBuffer`, which splits clean spoken clauses (preserving decimals, clock times, and natural hesitation ellipses, stripping markdown) into a 32-slot FIFO queue feeding a single dedicated GPU synthesis lane.
   - **`FasterQwen3TTS` (`Qwen/Qwen3-TTS-12Hz-0.6B-Base`, `bfloat16` + SDPA + CUDA Graphs)** streams binary-framed PCM16 WAV chunks (`[4B len][1B flags][4B synth_ms][WAV]`) with a dynamic 12 Hz token ceiling and trailing-silence cutoff to prevent EOS-miss babble loops. First audio plays in ~250–400 ms while subsequent sentences queue seamlessly behind it.

---

### 5.3 Live Zero-Shot Voice Cloning

Asking Sera to imitate someone's voice triggers a complete live cloning pipeline with **zero extra VRAM**:
1. Sera asks for the person's name and calls `start_voice_imitation`, rendering a **3D particle 7-second draining ring** (`HABLA`) modulated by live mic RMS.
2. The browser captures 7 seconds of PCM16 audio and posts it to `POST /api/v1/voice/imitate`.
3. Go removes DC offset, trims leading/trailing silence (keeping 160 ms breath padding), normalizes peaks to `-1.5 dBFS`, resamples to **24 kHz mono WAV**, and transcribes it cleanly via the STT worker (`/api/v1/stt/transcribe-wav`, music hotwords disabled).
4. `POST /voices/register` on the Qwen3-TTS worker stores the ephemeral clip in `/tmp/sera_session_voices` (LRU-capped at 3 session voices), warms its prompt cache (~200 ms), and immediately switches Sera's voice until `reset_voice` restores her default profile.

---

### 5.4 TypeSafe JEV System One (3 Probabilistic Roles)

Instead of prompting a generative LLM for control-plane decisions, AGI-Sera delegates structured binary judgements to **TypeSafe JEV System One** (`noul` calibrated probabilities in `[0..1]`, with deterministic local fallbacks if unconfigured):

| Role | Location | How It Works |
| :--- | :--- | :--- |
| **1. Turn-Taking & Barge-In Gate** | `turngate/infrastructure/jev/client.go` | Evaluates 3 orthogonal `noul` verdicts in 1 POST (`is_coherent_speech`, `is_directed_to_assistant`, `is_complete_turn`) using weakest-link thresholds (`0.70 / 0.62 / 0.52` for barge-in; `0.55 / 0.36 / 0.48` while idle) to choose `respond`, `wait_more`, `ignore`, or `interrupt_and_respond`. |
| **2. Per-Turn Intent & Tool Router** | `turngate/infrastructure/jev/game_router.go` | Evaluates up to **12 parallel `noul` questions** in 1 round-trip (`is_game_related`, `wants_music_control`, `wants_camera_control`, `wants_voice_imitation`, `wants_to_stop_game`, `asks_self_architecture`, etc.) to dynamically inject only relevant prompt blocks and build a strict per-turn tool allowlist. |
| **3. Lyric-Aware DJ Reranker** | `music/infrastructure/vibes/jev_reranker.go` | Scores up to 36 pre-filtered local tracks in <=2 parallel batches of <=18 rows using real lyric excerpts so DJ playlists match emotional/lyrical truth rather than superficial keywords. |

---

### 5.5 Computer Vision & Touchless Hand Gestures

Vision is split cleanly between **zero-latency browser tracking** and **heavyweight local CUDA scene understanding**:

- **Client-Side Browser Vision (`BrowserHandGestureTracker.ts`, 30–60 FPS):**
  - Runs **`@mediapipe/tasks-vision`** (`HandLandmarker` on GPU/WASM with CPU fallback + `FaceLandmarker` 52 blendshapes at ~8 Hz).
  - Drives all touchless interactions directly without round-tripping to the server:

| Gesture | Action |
| :--- | :--- |
| `🤏` Single Pinch (drag) | Orbit 3D camera around Sera |
| `✌️` Victory V / Dual Pinch | Zoom camera in and out |
| `✋` Left Palm + `🤏` Right Pinch (0.28 s) | DJ Crossfade → **Next Track** |
| `✋` Right Palm + `🤏` Left Pinch (0.28 s) | DJ Crossfade ← **Previous Track** |
| `✋` Open Palm + `✌️` Victory V (move up/down) | Air Volume Fader (`8%–100%` Ambient / `10%–200%` Party Boost) |
| `🤘` Rock Horns + `✋` Open Palm (0.35 s) | Summon **Hands-Free DJ Booth** in Party Mode |
| `🙌 ↑` Both Palms Raised Up | Exit Party Mode (0.56 s) or abort active Arcade Game (1.0 s) |

- **Server-Side CUDA Perception (`backend/workers/vision/`, `:8003`):**
  - Receives throttled browser JPEG frames (never touches `/dev/video*`) with **latest-frame-only non-blocking backpressure** so stale frames are dropped rather than queued.
  - **MediaPipe Face + Hand Landmarker:** 478 facial landmarks (including iris offsets) + 4×4 3D head-pose matrix compute real gaze direction (`frente`, `izquierda`, `derecha`, `arriba`, `abajo`) and hand bounding boxes.
  - **`YOLOE-26l-seg` (FP16 CUDA, `YOLOE-11s-seg` / `yolov8s-worldv2` fallback):** Open-vocabulary object & eyewear detector running curated prompts, spatially matched against MediaPipe hand boxes (`holding_left`, `holding_right`, `nearby`) and the eye band (`wearingGlasses`).
  - **`SegFormer-b2-clothes` (`mattmdjaga/segformer_b2_clothes`, ~1 Hz FP16):** Pixel-accurate semantic parsing of upper garments, hats, and sunglasses, fed into a perceptual **CIE L\*a\*b\* color analyzer** (25 indoor-calibrated color anchors resisting warm bulb tint).
  - **`rizvandwiki/gender-classification-2` (ViT, ~0.7 Hz FP16):** Runs on frontal face crops (`|yaw| <= 28°`).
  - **`PerceptionStabilizer`:** Applies temporal smoothing/hysteresis so Sera receives stable visual awareness (`VisualAwareness`) in `<80 ms` per turn without flicker.

---

### 5.6 Homeostatic Mood & Multimodal Emotion Fusion

- **5-Axis Homeostatic Mood (`SessionMoodEngine`):** Tracks `pique` (competitiveness), `humor`, `curiosidad`, `aburrimiento` (rises slowly during >45 s idle spells), and `cercania` (rapport, 30 min decay). Every axis decays exponentially back toward baseline over its own time constant (`4–30 min`), stores up to 5 session milestone memories, enforces opener & catchphrase anti-repetition cooldowns, and exposes a live `difficultyBoost` (`[0..1]`) that sharpens Sera's AI in subsequent arcade matches.
- **Conservative Multimodal Emotion Fusion (`FuseEmotionalCue`):** Combines stabilized client-side facial expressions (`FacialEmotionStabilizer`) with STT vocal prosody (`VocalProsody`), suppressing contradictory signals (e.g., weak smile + flat low voice) and injecting an emotional cue only when fused confidence reaches `>= 0.65`.
- **Ambient World Awareness (`OpenMeteoProvider`):** Refreshes local weather from Open-Meteo every 15 minutes in the background while injecting exact local clock/timezone context at `0 ms` per-turn latency.

---

### 5.7 Morphing 3D Particle Arcade Games

All three games live in `frontend/src/modules/game/domain/` as pure TypeScript engines partitioning fixed slices of the 14,000-particle buffer with procedural **Web Audio SFX** (`WebAudioGameSfx.ts`), in-world 3D particle hearts/scores (`InGameParticleOverlay`, `ScoreDigitCloud`), live voice callouts (`life_lost`, `wave_milestone`, `new_record_live`, `game_over`), and persistent JSON leaderboards (`data/leaderboard.json`):

- **Space Shooter (`space_shooter`):** Dual-hand pinch controls pilot twin cyan/emerald starships with auto-fire against Scout, Interceptor, and Cruiser waves.
- **Neon Pong (`neon_pong`):** Single-hand vertical control rallies a vortex ball (40-segment comet trail) against Sera's crimson AI paddle—whose sharpness scales with her `difficultyBoost`.
- **Tank 1990 (`tank_1990`):** Battle City-inspired 13×9 destructible brick & steel maze defending a golden base core. Pinch hand navigates grid corridors, open hand aims/auto-fires, and closing a fist locks into turret mode for a rapid 6-shot burst.

---

## 6. Autonomous Voice Tools

Registered in `backend/internal/tools/registry.go` and exposed dynamically per turn via the JEV allowlist router:

| Tool | Description |
| :--- | :--- |
| `play_music` | Plays an instant fuzzy-matched local track/artist radio or downloads via `yt-dlp` (max 10 min) with automatic lyric alignment |
| `curate_dj_set` | Runs the 4-stage AI DJ pipeline to assemble and launch a 5–20 track lyric-verified mood/vibe playlist |
| `control_music` | Executes `pause`, `resume`, `next`, `previous`, `stop`, `volume_up`, `volume_down`, `enter_music_mode`, `exit_music_mode`, `toggle_base` |
| `list_music` | Fuzzy-searches the local catalog or pulls a random 15-track karaoke sample |
| `start_swarm_game` | Morphs the swarm into `space_shooter`, `neon_pong`, or `tank_1990` (enforces game + player name first) |
| `stop_swarm_game` | Dissolves the active arcade arena back into Sera's synaptic cloud |
| `get_leaderboard` | Queries rankings per game and renders the 3D particle leaderboard hologram |
| `control_camera` | Controls browser camera power and live preview (`show_preview`, `hide_preview`, `enable`, `disable`) |
| `start_voice_imitation` | Arms the 7-second 3D countdown to record and clone a live session voice |
| `reset_voice` | Restores Sera's default neural voice immediately for the current reply |

---

## 7. Technology Stack & Model Reference

| Subsystem | Technology / Model | Role & Runtime |
| :--- | :--- | :--- |
| **3D Engine & Shaders** | Three.js `0.187`, React Three Fiber `9`, Drei `10`, Postprocessing Bloom, GLSL, `maath` | 10k–26k adaptive particle swarm, holograms, karaoke, album art, arcade (Browser GPU) |
| **Frontend Runtime** | React `19`, TypeScript (strict), Vite `8`, Tailwind CSS `4`, Zustand `5`, Oxlint, Vitest | Zero-UI SPA / PWA served statically by Go |
| **Audio DSP & Capture** | Web Audio API (`AudioWorklet`, `BiquadFilter`, `DynamicsCompressor`, `AnalyserNode`) | Dual-deck mixer, Voice-Pocket EQ, 16 kHz AEC mic streaming, procedural SFX |
| **Core Backend** | Go `1.24`, `net/http`, `coder/websocket` | Hexagonal/DDD orchestrator, SSE/WS gateway, music & auth (`127.0.0.1:8787`) |
| **LLM Orchestration** | OpenRouter API (default `openai/gpt-6-luna`) | Streaming conversation, tool calling, batch music vibe indexing (Cloud HTTPS) |
| **Probabilistic Judge** | TypeSafe **JEV System One** (`jev-latest`) | Turn-taking gate, 12-signal intent/tool router, lyric-aware DJ reranker (Cloud HTTPS) |
| **Speech-to-Text** | `Silero VAD v6` + `faster-whisper` (`large-v3-turbo`, CTranslate2 `int8`) | Streaming STT, CTranslate2 hotwords, `<3 ms` prosody, LRC calibration (`127.0.0.1:8004`) |
| **Text-to-Speech** | `Qwen/Qwen3-TTS-12Hz-0.6B-Base` (`FasterQwen3TTS`, `bfloat16` + CUDA Graphs) | Streaming neural voice + zero-shot session cloning (`127.0.0.1:8002`; Kokoro fallback) |
| **Computer Vision** | Browser `@mediapipe/tasks-vision`; Server `YOLOE-26l-seg`, `SegFormer-b2-clothes`, ViT Gender, CIELAB | 30–60 FPS hand gestures & blendshapes (Browser); scene perception (`127.0.0.1:8003`) |
| **Studio Karaoke Aligner** | `HTDemucs` (fallback `BS-RoFormer`) + `torchaudio MMS-FA` + `faster-whisper` | Ephemeral vocal separation & ~20 ms forced alignment (On-demand subprocess, 0 MiB idle) |
| **Media & Ingress** | `yt-dlp`, `ffmpeg`, SQLite (`mode=ro`), Open-Meteo, Cloudflare Tunnel, `systemd --user` | Audio ingestion/normalization, weather, zero-open-port HTTPS/WSS ingress |

---

## 8. Repository Layout

```text
AGI-Sera/
├── AGENTS.md                       # Hexagonal + DDD dependency rules & Conventional Commit standards
├── DESIGN.md                       # Void color tokens, visual principles & particle choreography
├── docs/assets/                    # Brand logo and verified zero-UI runtime screenshots
├── backend/
│   ├── cmd/server/main.go          # Composition root wiring ports, adapters, and bridges
│   ├── data/
│   │   ├── leaderboard.json        # Persistent per-game arcade high scores
│   │   └── music/                  # sera_downloads/, spotify_catalog/, vibes_cache.json, custom_transitions.json
│   ├── internal/
│   │   ├── auth/                   # Authorized email allowlist, 6-digit OTP, HMAC-signed cookies
│   │   ├── conversation/           # AskSera use case, SentenceBuffer, SessionMoodEngine, HTTP/SSE/WS, Open-Meteo
│   │   ├── leaderboard/            # Arcade ranking domain & JSON persistence
│   │   ├── music/                  # Hybrid catalog, phonetic search, AI DJ curation, JEV reranker, lyrics sync, yt-dlp
│   │   ├── perception/             # Vision worker client & visual state domain
│   │   ├── tools/                  # 10 autonomous LLM voice tools
│   │   └── turngate/               # Echo/hallucination vetoes & JEV System One turn/intent clients
│   ├── workers/
│   │   ├── qwen_tts/               # Streaming FasterQwen3TTS FastAPI CUDA worker (:8002)
│   │   ├── vision/                 # YOLOE-26l-seg + SegFormer + Gender + MediaPipe CUDA worker (:8003)
│   │   ├── stt/                    # Silero VAD + faster-whisper + prosody FastAPI CUDA worker (:8004)
│   │   ├── lyrics_aligner/         # On-demand HTDemucs/BS-RoFormer + MMS-FA studio aligner
│   │   └── kokoro/                 # Legacy lightweight ONNX TTS worker fallback
│   └── .env.example                # Full environment variable template
└── frontend/
    ├── public/                     # PWA manifest, service worker, icons
    └── src/
        ├── App.tsx                 # Full-viewport zero-UI composition root
        └── modules/
            ├── auth/               # Session store & pre-session OTP access gate
            ├── avatar/             # R3F canvas, adaptive GPU tiers, GLSL shaders, synaptic arcs, SSE adapter
            ├── game/               # Space Shooter, Neon Pong, Tank 1990, 3D particle HUD & Web Audio SFX
            ├── music/              # Dual-deck WebAudioMusicEngine, ParticleAlbumArtEngine, ParticleKaraokeEngine, DJ loop
            ├── particles/          # 4-act BootCinematicEngine (+ procedural audio) & ParticleHologramEngine
            ├── pwa/                # Wake Lock hook, isotipo mark, PWA install helper
            ├── vision/             # Browser MediaPipe hand/face tracker, gesture controller, emotion stabilizer
            └── voice/              # 16 kHz AudioWorklet mic adapter, WS client, voice cloning bridge
```

---

## 9. Getting Started

### Prerequisites

- **Go** `1.24+`, **Node.js** `20+`, **Python** `3.11+` + [`uv`](https://docs.astral.sh/uv/)
- **NVIDIA GPU with CUDA** (12 GB VRAM recommended for all three persistent workers simultaneously)
- **`ffmpeg`** and **`yt-dlp`** on `PATH`
- **OpenRouter API Key** (required); **TypeSafe JEV API Key** (optional, recommended for semantic barge-in, tool routing, and lyric-aware DJ curation)

### 1. Configure Environment

```bash
cp backend/.env.example backend/.env
```

Set `OPENROUTER_API_KEY` (and optionally `TYPESAFE_API_KEY`). Leave `AUTH_ALLOWED_EMAILS` empty for open local development, or configure allowed emails + SMTP credentials for OTP authentication.

### 2. Start Local CUDA Workers

Each worker isolates its dependencies with `uv`:

```bash
# Terminal 1 — Qwen3-TTS Streaming Worker (:8002)
cd backend/workers/qwen_tts && uv sync && uv run python server.py

# Terminal 2 — Vision Perception Worker (:8003)
cd backend/workers/vision && uv sync && uv run python server.py

# Terminal 3 — Faster-Whisper + Silero VAD STT Worker (:8004)
cd backend/workers/stt && uv sync && uv run python server.py
```

Optional on-demand studio karaoke aligner (0 MiB idle VRAM; invoked automatically by Go):

```bash
cd backend/workers/lyrics_aligner && uv sync
```

### 3. Build Frontend & Run Go Orchestrator

```bash
# Build production SPA bundle (served directly by Go from ../frontend/dist)
cd frontend && npm install && npm run build

# Build and start Go server on 127.0.0.1:8787
cd ../backend && go build -o bin/server ./cmd/server && ./bin/server
```

Open `http://127.0.0.1:8787` in a WebGL2-capable browser (or run `npm run dev` in `frontend/` for Vite HMR during development).

---

## 10. Production Deployment, Security & Dev Toggles

### 24/7 Loopback Architecture & Hardening

- **Zero Open Ports:** `BIND_HOST=127.0.0.1` keeps Go (`:8787`) and all CUDA workers (`:8002–:8004`) strictly on loopback; **Cloudflare Tunnel (`cloudflared`)** bridges external HTTPS/WSS traffic.
- **Hardened Static & API Layer:** Go serves `frontend/dist` directly with dotfile blocking (`/.env`, `/.git`), path-traversal guards, immutable asset caching, strict HTTP security headers (`X-Frame-Options: DENY`, `nosniff`, `Permissions-Policy`, conditional `HSTS`), CSWSH WebSocket `OriginPatterns`, bounded 4,096-IP sliding-window OTP rate limiting (`6 req / 10m` code requests; `15 / 10m` verifications), and minimized unauthenticated `/health` output (`{"status":"ok"}`).
- **VRAM & Memory Hygiene:** Persistent workers maintain ~5.1 GiB flat VRAM with `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True`; heavy vocal separation runs strictly in ephemeral subprocesses; `systemd --user` (`sera.target`) manages automatic restarts and boot persistence:

```bash
systemctl --user start sera.target       # Launch full stack
systemctl --user stop sera.target        # Reclaim 100% GPU VRAM
systemctl --user list-units 'sera*'      # Inspect service health
```

### Verification Commands

```bash
# Frontend: type-check, production build, Oxlint, and Vitest suite
cd frontend && npm run build && npm run lint && npm run test

# Backend: race-checked unit tests and binary build
cd backend && go test -race -count=1 ./... && go build -o bin/server ./cmd/server
```

### Hidden Developer & Fallback Keyboard Shortcuts

Runtime operation is 100% voice- and gesture-driven with no visible HUD. For desktop debugging or mic-free testing:

| Key | Function |
| :--- | :--- |
| `C` | Toggle hidden text chat fallback & live turn-gate diagnostics |
| `M` | Toggle hidden music library & karaoke catalog drawer |
| `R` | Toggle hidden arcade leaderboard inspector |
| `V` | Toggle camera perception streamer preview |
| `D` | Toggle Leva shader & particle calibration panel |
| `Esc` | Abort active 3D arcade game and return to synaptic cloud |

---

## Additional Documentation

- [AGENTS.md](AGENTS.md) — Hexagonal/DDD architectural boundaries and Conventional Commit rules.
- [DESIGN.md](DESIGN.md) — Visual direction, void color tokens, and 3D particle choreography specification.
