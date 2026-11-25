# Frontend Stack & Avatar Specification

Resumen técnico compacto del stack de Fase 1 en `frontend/` y la definición visual y funcional del avatar de **AGI-Sera**.

## Stack Tecnológico (Fase 1)

| Tecnología | Rol | Para qué se usa |
| :--- | :--- | :--- |
| **React 19 + TypeScript + Vite** | Base de aplicación | Estructura UI, tipado estricto y empaquetado rápido con HMR. |
| **`three` + `@types/three`** | Motor 3D (WebGL) | Renderizado de sistemas de partículas (`BufferGeometry`, atributos por punto, cámaras y materiales personalizados). |
| **`@react-three/fiber`** | Puente React ↔ Three.js | Manejo declarativo del `<Canvas>`, ciclo de vida/limpieza de GPU y bucle `useFrame` a 60–120 fps sin re-renders de React. |
| **`@react-three/drei`** | Utilidades 3D | Helpers de cámara cinematográfica, shaders y optimización de escena. |
| **`@react-three/postprocessing` + `postprocessing`** | Postprocesado GPU | Efecto **Bloom** (brillo energético en partículas) y contraste visual en un pase optimizado. |
| **`vite-plugin-glsl`** | Carga de shaders | Permite importar archivos `.vert`, `.frag` y `.glsl` como módulos para ejecutar ruido orgánico, reactividad de audio y *morphing* directamente en GPU. |
| **`maath`** | Matemática y suavizado | Interpolación amortiguada (`damp` / `damp3`) para suavizar amplitud del micrófono, transiciones de forma y movimientos de cámara dentro de `useFrame`. |
| **`zustand`** | Estado síncrono | Adaptador de estado en `infrastructure/` legible desde `useFrame` vía `getState()` sin re-renders (estado del avatar, energía de voz, progreso de morphing, puntaje). |
| **`tailwindcss` + `@tailwindcss/vite`** | Estilos HUD | Capas mínimas flotantes estilo **glassmorphism** (`backdrop-blur`, transparencias sutiles) sobre el canvas 3D. |
| **Web Audio API** *(nativa)* | Captura y análisis de voz | `getUserMedia` + `AnalyserNode` (FFT) para obtener volumen (RMS) y bandas de frecuencia del micrófono en tiempo real sin librerías externas. |
| **`leva`** *(dev)* | Panel de calibración | Ajuste en vivo de densidad de puntos, bloom, turbulencia y sensibilidad de audio durante el desarrollo. |
| **`vitest`** *(dev)* | Pruebas unitarias | Validación aislada de `domain/` y `application/` (estados, transiciones y normalización de señales) sin depender de WebGL ni del DOM. |

> **Fases futuras (previstas en arquitectura, aún no instaladas):** detección de actividad de voz (`VAD`) para manos libres sin botones y transporte en tiempo real (`WebRTC` / `WebSockets`) para la IA conversacional.

---

## Definición del Avatar: Enjambre Sináptico

- **Concepto visual:** Una **nube neural fluida y orgánica** formada por miles de puntos luminosos en 3D con cúmulos de mayor densidad (nodos sinápticos) en movimiento continuo mediante ruido procedural (*curl noise*) en GPU y acabado *bloom*.
- **Interacción principal (*voice-first*):** Diseñado para control casi exclusivo por voz, con interacción mínima o nula de teclado/mouse. El HUD se limita a paneles *glass* flotantes y no intrusivos (ej. marcador **Máquina vs. Jugador** e indicador de estado).
- **Estados y reactividad a la voz:**
  - **`idle`:** respiración lenta y deriva orgánica en equilibrio.
  - **`listening`:** el enjambre se contrae suavemente hacia el centro y vibra según el volumen y las frecuencias captadas por el micrófono.
  - **`thinking`:** mayor densidad en nodos internos y pulsos luminosos propagándose a través de la nube como actividad sináptica.
  - **`speaking`:** expansión rítmica y ondas sincronizadas con la cadencia de la voz de la IA.
- **Mecánica morfológica (Avatar ↔ Minijuego):** Las partículas no son estáticas; usan un sistema de *morphing* en GPU (`posición avatar ↔ posición destino`) que permite que el enjambre se **descomponga y fluya** para esculpir el tablero, piezas u objetivos de un minijuego y, al terminar, se **disuelva y rearme** nuevamente en el avatar.
- **Alineación Hexagonal + DDD:** `domain/` modela únicamente estados, transiciones y métricas de voz/juego; `infrastructure/three/` e `infrastructure/audio/` encapsulan Three.js, shaders y Web Audio API tras puertos desacoplados.
