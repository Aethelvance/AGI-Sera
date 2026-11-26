# DESIGN.md — AGI-Sera Visual & UX System

Documento vivo de dirección visual para **AGI-Sera**. Se actualiza sobre la marcha conforme validamos la estética del avatar y el HUD en vivo.

---

## 1. Principios Fundamentales

- **Tema único: Dark absoluto (sin Light Mode).** No existe tema claro ni selector de tema. Todo vive sobre negros absolutos para eliminar límites visuales de la pantalla y dar la sensación de que el enjambre y el HUD flotan en el vacío con estética futurista.
- **El espacio 3D es el protagonista.** Viewport completo (`100dvh`), sin barras, contenedores ni marcos innecesarios.
- **Experiencia *voice-first*.** Interacción de mouse y teclado prácticamente nula; el estado del sistema se comunica principalmente a través de la física, densidad y luz del avatar.
- **HUD mínimo estilo Glass.** Solo elementos flotantes esenciales, translúcidos, sin bloquear el centro del enjambre.

---

## 2. Paleta de Color (Oscuros Absolutos + Luz Emisiva + Glass)

| Rol | Token / Referencia | Uso |
| :--- | :--- | :--- |
| **Void Canvas** | `#000000` | Fondo principal del canvas 3D y viewport (vacío flotante). |
| **Deep Surface** | `#05060A` | Fallback / capas profundas sin perder oscuridad total. |
| **Glass Fill** | `rgba(255, 255, 255, 0.04)` | Relleno de cápsulas HUD flotantes con `backdrop-filter: blur(12px)`. |
| **Glass Border** | `rgba(255, 255, 255, 0.10)` | Borde fino (`1px`) para delinear el cristal en el vacío. |
| **Text Primary** | `#F4F6FA` | Valores clave y foco principal. |
| **Text Secondary** | `#8A94A6` | Etiquetas discretas y metadatos. |
| **Swarm Idle / Halo** | `#F4F7FF` | Blanco estelar frío para reposo y halo exterior del enjambre. |
| **Swarm Speaking Core** | `#FF1F4B` | **Carmesí Rubí espectral** naciendo desde el núcleo y nodos sinápticos al hablar (contraste moderno sobre `#000000`, evitando el rojo alarma plano). |
| **Swarm Peak Accent** | `#FFE4EC` | Incandescencia blanco-rosa en los centros de máxima energía para un *Bloom* cinematográfico. |

---

## 3. Estética y Coreografía del Avatar — Enjambre Sináptico

- **Presencia flotante:** 14,000 partículas volumétricas sobre `#000000` con *Bloom* controlado y cámara fluida (`CameraControls`, zoom acotado entre `3.4` y `9.5`).
- **Reposo (`idle`):** Deriva orgánica 3D con *Simplex Noise*, respiración radial lenta y blanco estelar puro.
- **Pensando (`thinking` — Concentración orgánica + flujo tipo río + rayitos finos en blanco puro, cero rojo):** Al pensar, la nube se acerca suavemente hacia el centro (~18–27% más compacta, como concentrándose sin perder volumen) y las partículas pasan a corrientes cohesivas tipo río 3D. Sus 16 núcleos internos se iluminan en blanco puro mientras **2 a 3 rayitos eléctricos delgados de opacidad y grosor variables** (desde chispas traslúcidas ultra-finas hasta arcos nítidos) conectan ideas en cadena (`A → B → C`) a un ritmo sereno. Al iniciar la voz, la nube se expande de nuevo y cede el paso al carmesí.
- **Hablando (`speaking`):**
  - **Anticipación (*inhale*):** Breve contracción del núcleo (~11%) al iniciar una frase mientras se enciende el corazón carmesí.
  - **Articulación orgánica:** Ondas acústicas concéntricas 3D con retardo de fase por capas (*follow-through*), modulación armónica sutil por bandas vocales (graves/medios/agudos) y sinapsis internas carmesí.
  - **Asentamiento (*settle*):** Al callar, el carmesí se repliega hacia el núcleo y regresa suavemente a blanco.
- **Morphing futuro:** Descomposición fluida del enjambre hacia geometría de minijuegos y reensamblado al finalizar.

---

## 4. HUD Glass (Reglas Base)

- Posicionamiento periférico (inferior/esquinas), manteniendo despejado el centro del enjambre.
- **PiP de Percepción Visual (esquina superior derecha):** Botón mínimo Glass (`Cámara`, atajo `V`, preparado para disparo futuro por 2 palmadas) que solicita permiso de cámara nativa del navegador (`getUserMedia`) y despliega un marco estilo *streamer* (`316px`, 16:9) con toggles de `Gestos`, `Overlay` y `Apagar`, telemetría en vivo (mirada, género estimado, prenda superior + color CIELAB, lentes y objetos) y control gestual local a 30–60 FPS sobre la nube 3D (pinza para orbitar, gesto en `V` o 2 pinzas para zoom).
- **Control de Voz Full-Duplex (inferior):** Botón Glass `Hablar / Voz ON` con captura `AudioWorklet` (AEC + supresión de ruido), transcripción en vivo (`Silero VAD` + `faster-whisper large-v3-turbo`), compuerta semántica **JEV System One** para *barge-in* sin falsos positivos (Sera mantiene 100% de volumen hasta corte confirmado) y barra de texto ocultable con tecla `C`.
- `pointer-events: none` por defecto en el contenedor superpuesto.
- Numerales tabulares (`tabular-nums`) para índices, puntajes y métricas.
- Panel de calibración `leva` oculto por defecto (atajo de desarrollo: tecla `D`).

---

## 5. Decisiones Abiertas (Para Definir Sobre la Marcha)

- [ ] **Paleta para estados futuros:** definir tono de núcleo para `listening` (cuando escucha al usuario) y `thinking` (procesando respuesta).
- [ ] **Tipografía del HUD:** definir fuente sans geométrica + mono para marcadores Máquina vs. Jugador.
- [ ] **Lenguaje visual de minijuegos:** contraste de partículas de la IA vs. jugador durante la partida.
