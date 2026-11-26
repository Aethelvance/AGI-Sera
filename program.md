# AGI-Sera — Guía Completa de Ejecución, Arquitectura y Requisitos (`program.md`)

Documentación operativa para levantar **AGI-Sera** exactamente como funciona actualmente: avatar 3D de 14,000 partículas sinápticas (Zero-HUD), conversación de voz full-duplex con filtro inteligente de turnos (JEV), percepción visual en vivo, 3 minijuegos controlados con gestos de manos, Modo Fiesta + Karaoke 3D sincronizado por sílabas y descarga/calibración automática de música.

---

## 1. Arquitectura de Servicios en Vivo (5 procesos simultáneos)

Para que AGI-Sera funcione al 100% deben estar activos estos **5 servicios locales** (más 2 APIs externas):

| # | Servicio | Puerto | Stack / Motor | Rol en el sistema |
|---|---|---|---|---|
| 1 | **TTS Worker (`qwen_tts`)** | `127.0.0.1:8002` | Python 3.12 · FastAPI · `faster-qwen3-tts` · `Qwen3-TTS-12Hz-0.6B-Base` (CUDA `bfloat16`) | Síntesis de voz clonada de Sera en streaming (`hutao_p6.wav`). *(Alternativa CPU liviana en `backend/workers/kokoro`)* |
| 2 | **Vision Worker (`vision`)** | `127.0.0.1:8003` | Python 3.12 · FastAPI · MediaPipe + `YOLOE-11s-seg` + `SegFormer-b2-clothes` + `GenderClassifier` | Análisis visual ~6 FPS: presencia, mirada/dirección, prenda y color CIELAB, gorra, lentes, género, objetos en mano y cercanos. |
| 3 | **STT & Lyrics Aligner Worker (`stt`)** | `127.0.0.1:8004` | Python 3.12 · FastAPI · `Silero VAD v6` + `faster-whisper large-v3-turbo` (`int8` CUDA) | WebSocket de voz en tiempo real (`/ws/transcribe`), auto-calibración de offset LRC (`/api/v1/stt/calibrate-lrc`) y alineación progresiva de letras en bloques de 30 s (`/api/v1/stt/align-song-stream`). |
| 4 | **Backend Orquestador (Go)** | `0.0.0.0:8787` | Go 1.24+ · `coder/websocket` · Hexagonal + DDD | Orquesta LLM (OpenRouter), JEV (TypeSafe), TTS, STT, Visión, Ranking, Biblioteca musical (`yt-dlp` + `ffmpeg`), catálogo `SpotifyUltimate` y sincronización de letras (`LRCLIB` + `NetEase` + `Kugou` + Whisper). |
| 5 | **Frontend 3D + PWA (Vite)** | `0.0.0.0:5173` | React 19 · TypeScript · Three.js / R3F · MediaPipe HandLandmarker (WASM) · Web Audio API | Nube de 14,000 partículas, Hologramas 3D, Karaoke 3D, 3 minijuegos arcade, audio dual-deck con crossfade/ducking/boost 200%, tracking de manos a 30–60 FPS en el navegador y proxy `/api/*` + `/health` → `:8787`. |

### Servicios Externos (Internet)
- **OpenRouter API** *(obligatorio)*: LLM principal de Sera (por defecto `openai/gpt-6-luna`, con tool calling).
- **TypeSafe / JEV System One API** *(altamente recomendado)*: filtro de turnos vocales (evita ruido/eco/habla no dirigida) y router instantáneo de herramientas (`juegos`, `música`, `cámara`, `ranking`). Si no se configura `TYPESAFE_API_KEY`, el backend cae a heurísticas locales.
- **YouTube (`yt-dlp`) + `LRCLIB` / `NetEase` / `Kugou`** *(para descargar música nueva y letras)*: si las fuentes online no tienen letra o están desfasadas, entra el worker local `Faster-Whisper` en GPU.

---

## 2. Requisitos de Hardware y Sistema

### Hardware recomendado (configuración actual verificada)
- **GPU NVIDIA con CUDA** (ej. **RTX 4070 12 GB VRAM** o >= 8 GB VRAM) para correr simultáneamente:
  - `Qwen3-TTS-12Hz-0.6B-Base` (`bfloat16` en CUDA)
  - `faster-whisper large-v3-turbo` (`int8` en CUDA)
  - `YOLOE-11s-seg` + `SegFormer-b2-clothes` + `GenderClassifier`
- **RAM:** >= 16 GB.
- **Periféricos:** Micrófono + Webcam (accedidos desde el navegador mediante `getUserMedia`).
- **Navegador moderno:** Chromium / Chrome / Edge (WebGL2, Web Audio API, MediaPipe WASM, PWA).
  > Para abrirlo desde celular en red local (LAN), `getUserMedia` requiere contexto seguro (`HTTPS` o `localhost`).

### Binarios y runtimes del sistema operativo (Linux)
Instala y verifica en tu `PATH`:

| Herramienta | Versión probada | Para qué se usa |
|---|---|---|
| **Go** | `1.24+` (probado `1.27.4`) | Compilar y ejecutar `backend/cmd/server` |
| **Node.js + npm** | `24.x` (probado `v24.19.0`) | Frontend Vite, TypeScript, Vitest, Oxlint |
| **uv** (Astral) | `0.12+` | Gestionar entornos virtuales Python 3.12 (`uv sync` / `uv run`) de los 3 workers |
| **Python** | `3.12.x` (`>=3.12,<3.13`) | Requerido por todos los `pyproject.toml` de `backend/workers/*` |
| **FFmpeg** | `n7+` / `n9.0.2` | Normalización de audio descargado (`.m4a` AAC + loudnorm) y decodificación PCM 16 kHz para Whisper |
| **yt-dlp** | reciente (`2026.x`) | Búsqueda y descarga de audio desde YouTube (límite estricto de 10 min) |
| **Drivers NVIDIA + CUDA 12** | CUDA 12.x | Inferencia GPU en PyTorch y CTranslate2 (`nvidia-cublas-cu12`, `nvidia-cudnn-cu12`) |

Verificación rápida:
```bash
go version
node -v
uv --version
ffmpeg -version | head -n 1
yt-dlp --version
nvidia-smi
```

---

## 3. Dependencias de Software por Módulo

### Backend Go (`backend/go.mod`)
- `github.com/coder/websocket` (proxy WebSocket de voz navegador ↔ Go ↔ STT worker)
- Biblioteca estándar de Go (`net/http`, `encoding/json`, `os/exec`, etc.)

### Frontend (`frontend/package.json`)
- **UI & Estado:** `react`, `react-dom`, `zustand`, `tailwindcss` (`@tailwindcss/vite`)
- **Motor 3D & Shaders:** `three`, `@react-three/fiber`, `@react-three/drei`, `@react-three/postprocessing`, `postprocessing`, `maath`, `vite-plugin-glsl`
- **Visión / Gestos en el navegador:** `@mediapipe/tasks-vision` (HandLandmarker local a 30–60 FPS)
- **Dev / QA:** `vite`, `typescript`, `vitest`, `oxlint`, `leva`

### Python Workers (`backend/workers/*/pyproject.toml`)
- **`qwen_tts`**: `faster-qwen3-tts`, `qwen-tts`, `torch`, `fastapi`, `uvicorn`, `soundfile`, `huggingface-hub`
- **`vision`**: `fastapi`, `uvicorn`, `opencv-python-headless`, `numpy`, `pillow`, `mediapipe`, `ultralytics`, `transformers`, `torch`, `torchvision`, `huggingface-hub`, `CLIP`
- **`stt`**: `fastapi`, `uvicorn[standard]`, `faster-whisper`, `numpy`, `onnxruntime`, `nvidia-cublas-cu12`, `nvidia-cudnn-cu12`
- **`kokoro`** *(opcional, respaldo CPU si no usas `qwen_tts`)*: `kokoro-onnx`, `fastapi`, `uvicorn`, `soundfile`, `numpy`

---

## 4. Archivos Locales, Modelos y Variables de Entorno

### 4.1 Variables de entorno (`backend/.env`)
Crea `backend/.env` basado en `backend/.env.example`:

```env
PORT=8787
CORS_ORIGIN=http://localhost:5173

# Obligatorio: API Key de OpenRouter
OPENROUTER_API_KEY=tu_api_key_de_openrouter
OPENROUTER_MODEL=openai/gpt-6-luna

# Recomendado: API Key de TypeSafe / JEV System One (turn gate + tool router)
TYPESAFE_API_KEY=tu_api_key_de_typesafe

# URLs de workers locales
TTS_URL=http://127.0.0.1:8002
TTS_VOICE=hutao_p6
TTS_LANG=es
TTS_SPEED=1.0
VISION_URL=http://127.0.0.1:8003
STT_URL=http://127.0.0.1:8004

# Opcional: catálogo local read-only de SpotifyUltimate (pistas + letras sílaba a sílaba)
SPOTIFY_ULTIMATE_STORAGE_DIR=/home/aethelvance/Projects/Spicetify/CustomApps/SpotifyUltimate/storage
```

### 4.2 Modelos y datos locales (ignorados en Git)
Al arrancar por primera vez, la mayoría de pesos se descargan automáticamente desde HuggingFace/Ultralytics a `backend/models/`, salvo la voz de referencia:

- `backend/models/voices/manifest.json` + `backend/models/voices/hutao_p6.wav` *(obligatorio para `qwen_tts`: referencia de voz clonada y su transcripción).*
- `backend/models/qwen3-tts/` *(caché HuggingFace de `Qwen/Qwen3-TTS-12Hz-0.6B-Base`).*
- `backend/models/stt/` *(caché de `faster-whisper large-v3-turbo` y `Silero VAD`).*
- `backend/models/vision/` *(modelos de `YOLOE-11s-seg`, `SegFormer-b2-clothes`, `GenderClassifier`).*
- `backend/data/leaderboard.json` *(se crea automáticamente con los rankings de los 3 minijuegos).*
- `backend/data/music/` *(pistas base ambientales + descargas `.m4a` + `library.json` + carpeta `lyrics/*.json`).*
- **Catálogo opcional SpotifyUltimate** (`SPOTIFY_ULTIMATE_STORAGE_DIR`): montado en **solo lectura** (actualmente 425 canciones, 420 con letra sincronizada por sílabas). Si la carpeta no existe, AGI-Sera sigue funcionando con su biblioteca local y descargas de YouTube.

---

## 5. Instalación Inicial (primera vez)

```bash
# 1. Instalar dependencias del Frontend
cd frontend && npm install

# 2. Preparar entornos Python de los 3 workers con uv
cd ../backend/workers/qwen_tts && uv sync
cd ../vision && uv sync
cd ../stt && uv sync

# 3. Compilar el binario del Backend Go
cd ../.. && go build -o bin/server ./cmd/server
```

---

## 6. Cómo Levantar Todo el Sistema (Paso a Paso)

Abre **5 terminales** (o pestañas de `tmux`) en orden, esperando a que los workers carguen sus modelos en GPU:

### Terminal 1 — Worker TTS (`:8002`)
```bash
cd backend/workers/qwen_tts
uv run python server.py
```
*Listo cuando veas `Uvicorn running on http://127.0.0.1:8002`.*

### Terminal 2 — Worker Visión (`:8003`)
```bash
cd backend/workers/vision
uv run python server.py
```
*Listo cuando veas `Uvicorn running on http://127.0.0.1:8003`.*

### Terminal 3 — Worker STT + Alineador de Letras (`:8004`)
```bash
cd backend/workers/stt
uv run python server.py
```
*Listo cuando veas `[stt-worker] ready on cuda (large-v3-turbo / int8)` y `Uvicorn running on http://127.0.0.1:8004`.*

### Terminal 4 — Backend Go (`:8787`)
```bash
cd backend
go build -o bin/server ./cmd/server && ./bin/server
```
*Listo cuando veas `[agi-sera-backend] listening on :8787 (...)`.*

### Terminal 5 — Frontend Vite (`:5173`)
```bash
cd frontend
npm run dev
```
*Abre `http://localhost:5173` en tu navegador y toca una vez la pantalla para despertar a Sera (desbloquea Web Audio, activa micrófono, cámara silenciosa y música ambiente).*

---

## 7. Verificación de Salud del Stack

Con los 5 servicios levantados, comprueba todo en un solo comando:

```bash
curl -s http://127.0.0.1:5173/health
```

Respuesta esperada cuando todo está operativo:
```json
{"jev":"ok","model":"openai/gpt-6-luna","status":"ok","stt":"ok","tts":"ok","vision":"ok","voice":"hutao_p6"}
```

---

## 8. Gestos, Comandos de Voz y Atajos Secretos

### Controles por Gestos (sin tocar teclado)
- **Pinza (1 mano):** rotar la nube 3D de Sera.
- **V de victoria (`✌️` sola):** acercar/alejar zoom en modo ambiente.
- **Palma abierta arriba + V en la otra mano (`✋ + ✌️`) subiendo/bajando:** volumen 3D en partículas (`8%–100%` en Ambiente / `10%–200% BOOST` en Modo Fiesta).
- **Palma izquierda arriba + Pinza derecha (`✋ izq + 🤏 der`):** siguiente canción con crossfade 2.1 s + triángulos 3D `▶▶`.
- **Palma derecha arriba + Pinza izquierda (`✋ der + 🤏 izq`):** canción anterior con crossfade 2.1 s + triángulos 3D `◀◀`.
- **Ambas palmas abiertas arriba (`🙌 ↑`):** salir del Modo Fiesta (despierta a Sera y reactiva micrófono) o salir de un minijuego (mantener `1 s`).
- **Minijuegos 3D:**
  - *Naves (`space_shooter`):* 2 pinzas (una por nave), disparo automático.
  - *Pong (`neon_pong`):* sube/baja tu mano para devolver la bola contra Sera.
  - *Tanques (`tank_1990`):* pinza = mover, otra mano abierta = apuntar, puño = torreta fija con ráfaga de 6.

### Herramientas que Sera ejecuta por Voz
- **Juegos:** `start_swarm_game`, `stop_swarm_game`, `get_leaderboard` (renderiza el ranking en partículas 3D mientras Sera habla).
- **Música & Fiesta:** `play_music` (búsqueda fuzzy/fonética local + Radio por Artista + descarga YouTube <= 10 min + calibración/alineación automática de letras), `control_music` (pausa, siguiente, anterior, volumen, entrar/salir Modo Fiesta), `list_music`.
- **Cámara:** `control_camera` (*"Sera, ábreme la cámara para verme"*, *"oculta la cámara"*, *"apaga la cámara"*).

### Atajos Secretos de Rescate/Debug en PC (pantalla Zero-HUD)
| Tecla | Acción |
|---|---|
| `C` | Mostrar/ocultar barra de chat manual, transcripción en vivo y telemetría JEV |
| `V` | Mostrar/ocultar vista previa PiP de cámara y detecciones visuales |
| `M` | Abrir/cerrar panel lateral de biblioteca musical y karaoke |
| `R` | Abrir/cerrar tabla de clasificación en panel HTML |
| `D` | Mostrar/ocultar panel de parámetros visuales Leva |
| `Esc` | Salir inmediatamente de una partida activa |
| Clic en la **lucesita inferior derecha** | Alternar micrófono o despertar de Modo Fiesta |

---

## 9. Comandos de Desarrollo y Pruebas

```bash
# Backend Go: pruebas + build
cd backend && go test ./... && go build -o bin/server ./cmd/server

# Frontend: pruebas unitarias + linter + typecheck + build de producción
cd frontend && npm test -- --run && npm run lint && npm run build

# Verificación rápida de sintaxis en workers Python
python3 -m py_compile backend/workers/stt/server.py backend/workers/vision/server.py backend/workers/qwen_tts/server.py
```
