/*
   🦅 SelvaStream Engine v1.0
   Arquitecto: Antigravity
   Misión: Encapsulamiento de reproducción segura y premium.
*/
import Hls from 'hls.js';

export const SelvaStream = {
    currentPlayerMovie: null,
    hls: null,
    lastScrapedStreams: [],
    showTraditional: false,
    // ⚠️ NO BORRAR NINGUNO DE LOS DOS. Hasta 2026-08-15 un comentario acá decía que
    // "solo los usa callMasterWorker (Real-Debrid)". ERA FALSO: al eliminar Real-Debrid
    // casi se borran y se habrían roto el chequeo de fuentes, el catálogo de Vimeus y
    // la exportación a hosting.
    //
    // El worker propio existe porque el navegador no puede pedirle nada directamente a
    // los proveedores (los bloquea CORS): hace de intermediario. Endpoints vivos:
    //   /flix/check          → ¿esta fuente responde? (auditoría de títulos)
    //   /flix/check-embed    → ¿este embed puntual sigue vivo?
    //   /flix/dipelis        → busca la peli en DiPelis y devuelve sus enlaces
    //   /flix/vimeus-catalog → trae el catálogo de Vimeus paginado
    //   /flix/extract-links  → saca el enlace real de un proveedor (ver exportManager.js)
    //
    // AUTH_TOKEN viaja como cabecera `x-selva-auth` en TODAS esas llamadas (9 sitios
    // entre main.js y este archivo): sin él el worker responde 401 y se cae todo lo
    // de arriba. Antes de tocar cualquiera de los dos, buscá MASTER_WORKER_URL y
    // AUTH_TOKEN en todo el proyecto.
    MASTER_WORKER_URL: 'https://icono-proxy.jnmcsky.workers.dev', // IconoServices Master Tunnel
    AUTH_TOKEN: import.meta.env.VITE_AUTH_TOKEN || localStorage.getItem('iconoservices_token') || '', // Token cargado desde Vercel (Seguridad)
    
    // 🔑 CREDENCIALES DE HOSTING (PPD)
    STREAMTAPE_LOGIN: import.meta.env.VITE_STREAMTAPE_LOGIN || '',
    STREAMTAPE_KEY: import.meta.env.VITE_STREAMTAPE_KEY || '',
    DOODSTREAM_KEY: import.meta.env.VITE_DOODSTREAM_KEY || '',
    VOE_API_KEY: import.meta.env.VITE_VOE_API_KEY || 'NanEKZVbkWymnPY3V48vr7OIEjCbhhWGUu66PYxhCwM6iUt5sgprQlrDaDFTpvRi',
    EARNVIDS_KEY: import.meta.env.VITE_EARNVIDS_KEY || localStorage.getItem('selva_earnvids_key') || '46965id2bbmonatu85cli',

    // 🎬 Vimeus (el reproductor real detrás de LaMovie): a diferencia de la
    // API Key (ak_..., server-only, NUNCA en el cliente), el view_key es fijo
    // por cuenta y la propia documentación de Vimeus dice que es seguro
    // pegarlo en el embed_url del lado del cliente — valida por dominio, no
    // es secreto de acceso a la cuenta.
    VIMEUS_VIEW_KEY: import.meta.env.VITE_VIMEUS_VIEW_KEY || 'bVQEGHe-bF4PjDWQ5xbzE2SPoBnj3ofRi2pj0VXPYzk',

    /**
     * Sanea la URL para evitar inyecciones maliciosas.
     * @param {string} url 
     * @returns {string}
     */
    sanitizeUrl(url) {
        if (!url) return '';
        try {
            const parsed = new URL(url);
            // Protocolos permitidos
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
            return url;
        } catch (e) {
            console.error('⚠️ URL de Cocona no válida para saneamiento:', url);
            return '';
        }
    },

    /**
     * Alterna la directiva de robots para ocultar el reproductor de los buscadores (Google / DMCA bots).
     * @param {boolean} hideFromBots
     */
    setRobotsShield(hideFromBots) {
        try {
            let meta = document.getElementById('meta-robots') || document.querySelector('meta[name="robots"]');
            if (!meta) {
                meta = document.createElement('meta');
                meta.name = 'robots';
                meta.id = 'meta-robots';
                document.head.appendChild(meta);
            }
            if (hideFromBots) {
                meta.content = 'noindex, nofollow, noarchive, nosnippet';
            } else {
                meta.content = 'index, follow';
            }
        } catch (e) {
            console.warn('⚠️ Error al ajustar escudo de robots:', e);
        }
    },

    /**
     * Inyecta el HTML del reproductor en el contenedor base (Búnker).
     */
    init() {
        const modal = document.getElementById('player-modal');
        if (!modal) {
            console.error('❌ Búnker player-modal no encontrado en index.html.');
            return;
        }

        // Si ya tiene contenido (ya fue inyectado), no lo duplicamos
        if (document.getElementById('player-back-btn')) return;

        modal.innerHTML = `
            <div class="player-back-arrow" id="player-back-btn" title="Atrás (Esc)" tabindex="0" role="button" data-tvnav>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"></line><polyline points="12 19 5 12 12 5"></polyline></svg>
            </div>

            <!-- Floating Top Controls (Fuentes y Selectores de Serie) -->
            <div id="player-top-controls" class="player-top-controls">
                <div id="player-controls-root"></div>
                <button id="floating-sources-btn" class="sources-btn-modern" data-tvnav onclick="SelvaStream.toggleVipMenu()">
                     📡 FUENTES VIP
                </button>
                <!-- Cuando el servidor responde pero con su página de error (no
                     tiene el título), el iframe "carga" bien y el vigilante no
                     puede darse cuenta. Esto deja saltar de un toque en vez de
                     ir a bucear al menú de fuentes. -->
                <button id="player-next-source-btn" class="sources-btn-modern" title="Este servidor no carga" data-tvnav
                        onclick="SelvaStream.siguienteFuente(SelvaStream.streamActual)">⏭ NO CARGA</button>
                <button id="player-expand-btn" class="sources-btn-modern" title="Pantalla completa" data-tvnav
                        onclick="SelvaStream.alternarPantalla()">⛶</button>
            </div>

            <!-- Sliding Fuentes Menu (Drawer) -->
            <div id="side-vip-menu" class="side-vip-menu">
                <div class="vip-menu-header">
                    <span>🚀 FUENTES DISPONIBLES</span>
                    <button onclick="SelvaStream.toggleVipMenu()" style="background:rgba(231,76,60,0.2); border:1px solid #e74c3c; color:white; border-radius:50%; width:30px; height:30px; display:flex; align-items:center; justify-content:center; cursor:pointer;">&times;</button>
                </div>
                <div id="vip-menu-list"></div>
            </div>

            <div class="video-layout">
                <div class="video-container" id="player-video-tap" tabindex="0" role="button" data-tvnav
                     title="Enfocar el video (para el play del control)"
                     onclick="try{document.getElementById('player-iframe')?.contentWindow?.focus();}catch(e){}">
                    <div id="player-loader" class="loader-overlay">
                        <div class="loader-logo">SELVAMOV</div>
                        <div class="loader-text">Explorando la selva...</div>
                        <div class="spinner-tropical"></div>
                    </div>
                    
                    <iframe id="player-iframe" src="" style="display:none;"
                        scrolling="no"
                        allow="autoplay"
                        allowfullscreen
                        referrerpolicy="origin">
                    </iframe>
                    
                    <div id="native-player-container" style="display:none; width: 100%; height: 100%; position: relative;">
                        <video id="native-video-player" style="width: 100%; height: 100%; background: #000;" controls playsinline webkit-playsinline></video>
                    </div>
                    
                    <!-- Aviso: doble toque/clic sobre el video abre el reproductor
                         de pantalla completa del proveedor. Se muestra unos segundos
                         al abrir en AMBAS vistas (celular y escritorio). -->
                    <div id="fullscreen-hint" style="display:none; position:absolute; bottom:14px; left:50%; transform:translateX(-50%); background:rgba(0,0,0,0.78); color:#fff; padding:7px 14px; border-radius:20px; font-size:11px; font-weight:700; z-index:120; white-space:nowrap; pointer-events:none; box-shadow:0 2px 10px rgba(0,0,0,0.5); transition:opacity 0.6s ease;"></div>

                    <!-- Start screen is kept hidden and serves only as fallback on severe errors -->
                    <div id="player-start-screen" class="player-start-screen" style="display:none;">
                        <div class="start-bg" id="start-bg"></div>
                        <div class="start-content">
                            <div class="start-info">
                                <h2 id="start-title">CARGANDO...</h2>
                                <div id="vip-status-msg" class="start-subtitle">🔍 Buscando señales VIP...</div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        `;

        document.getElementById('player-back-btn')?.addEventListener('click', () => {
            window.closePlayer ? window.closePlayer() : history.back();
        });

        // Las fuentes están siempre a la vista bajo el video: se re-mide la franja
        // cuando cambia el tamaño del video o de la fila de botones.
        if (typeof ResizeObserver !== 'undefined') {
            const ro = new ResizeObserver(() => this.syncFranja());
            const v = modal.querySelector('.video-layout');
            const c = document.getElementById('player-top-controls');
            const m = document.getElementById('side-vip-menu');
            if (v) ro.observe(v);
            if (c) ro.observe(c);
            if (m) ro.observe(m);
        }


        if (!document.getElementById('selva-player-css')) {
            const style = document.createElement('style');
            style.id = 'selva-player-css';
            style.innerHTML = `
                .player-start-screen {
                    position: absolute; top: var(--safe-top); left:0; width:100%; height: calc(100% - var(--safe-top));
                    z-index: 200; display: flex; align-items: center; justify-content: center;
                    background: #000; overflow: hidden;
                }
                .start-bg {
                    position: absolute; top:0; left:0; width:100%; height:100%;
                    background-size: cover; background-position: center;
                    filter: blur(20px) brightness(0.3); opacity: 0.6;
                    transform: scale(1.1);
                }
                .start-content {
                    position: relative; z-index: 10; text-align: center; color: white;
                    animation: fadeIn 0.8s ease-out;
                }
                .start-content h2 { font-size: 1.8rem; text-shadow: 0 4px 15px rgba(0,0,0,0.9); margin-bottom: 20px; font-weight: 800; padding: 0 20px; }
                .start-play-btn {
                    margin: 0 auto;
                    background: var(--primary); color: black; border: none;
                    padding: 15px 40px; border-radius: 60px; font-size: 1.1rem;
                    font-weight: 900; cursor: pointer; display: flex; align-items: center; gap: 10px;
                    transition: all 0.3s;
                    box-shadow: 0 10px 30px rgba(255,102,0,0.4);
                }
                @media (max-width: 600px) {
                    .start-content h2 { font-size: 1.3rem; }
                    .start-play-btn { padding: 12px 30px; font-size: 1rem; }
                }
                .start-play-btn:hover { transform: scale(1.05); box-shadow: 0 0 50px rgba(255,102,0,0.8); }
                .play-icon { font-size: 1.3rem; }
                .start-subtitle { margin-top: 12px; font-size: 0.75rem; opacity: 0.7; letter-spacing: 1.5px; }

                .guide-sidebar { width: 140px !important; min-width: 140px !important; flex-shrink: 0; font-size: 10px; }
                .video-container { flex: 1; }

                .vip-badge { background: #2ecc71; color: black; padding: 2px 6px; border-radius: 4px; font-size: 10px; margin-left: 5px; }
                .latino-badge { background: var(--primary); color: black; padding: 2px 6px; border-radius: 4px; font-size: 10px; margin-left: 5px; }
                
                /* Floating VIP Menu */
                .floating-sources-btn {
                    position: absolute; bottom: 80px; right: 20px; z-index: 250;
                    background: rgba(0,0,0,0.8); color: var(--primary); border: 1px solid var(--primary);
                    padding: 8px 15px; border-radius: 4px; font-weight: 800; font-size: 11px;
                    cursor: pointer; transition: all 0.3s;
                }
                .floating-sources-btn:hover { background: var(--primary); color: black; }
                
                .side-vip-menu {
                    position: absolute; top: 0; right: -300px; width: 300px; height: 100%;
                    background: rgba(10,10,10,0.95); backdrop-filter: blur(20px);
                    z-index: 10005; transition: right 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275);
                    border-left: 1px solid #333; padding: 18px 16px 20px 16px; overflow-y: auto;
                }
                .side-vip-menu.active { right: 0; }
                .vip-menu-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px; color: var(--primary); font-weight: 800; border-bottom: 1px solid #333; padding-bottom: 10px; }
                .vip-menu-header button { background: none; border: none; color: white; font-size: 24px; cursor: pointer; }

                /* En celular el panel de 300px se comía casi toda la pantalla y
                   tapaba el video. Pasa a hoja de ancho completo que sube desde
                   abajo en vez de entrar deslizando desde la derecha. */
                @media (max-width: 600px) {
                    /* position:fixed (no absolute) a propósito: en modo "acoplado"
                       el modal del player es un recuadro chico de 16:9 metido en
                       la ficha (no pantalla completa), y con absolute este panel
                       quedaba encerrado dentro de ese recuadro en vez de cubrir
                       la pantalla entera. */
                    .side-vip-menu {
                        position: fixed;
                        top: auto;
                        bottom: 0;
                        left: 0;
                        right: 0;
                        width: 100%;
                        height: 75vh;
                        max-height: 75vh;
                        border-left: none;
                        border-top: 1px solid #333;
                        border-radius: 20px 20px 0 0;
                        transition: transform 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275);
                        transform: translateY(100%);
                    }
                    .side-vip-menu.active {
                        right: 0;
                        transform: translateY(0);
                    }
                }

                /* En escritorio con el reproductor ACOPLADO (junto a la ficha), el
                   panel se superponía al video (mismo recuadro redondeado, se veía
                   como un marco encima tapando la imagen). Acá deja de flotar
                   encima: pasa a un bloque propio debajo del video, dentro del
                   mismo modal (que ya es flex-column), empujando la página en vez
                   de recortar la imagen. "order" lo reubica visualmente sin tocar
                   el DOM. Pierde la animación de deslizado lateral en este caso
                   puntual — trade-off aceptado a cambio de no tapar el video. En
                   pantalla completa (no acoplado) sigue deslizando desde la
                   derecha como siempre. */
                @media all {
                    /* SIEMPRE VISIBLE ARRIBA DEL VIDEO (escritorio, tablet y celular):
                       barra compacta de pastillas de servidor en una sola fila encima
                       del reproductor — ocupa mínimo espacio vertical. */
                    .player-modal.player-acoplado:not(.player-expandido) #side-vip-menu {
                        display: block;
                        visibility: visible;
                        pointer-events: auto;
                        transform: none;
                        inset: auto;
                        position: static;
                        width: 100%;
                        height: auto;
                        max-height: none;
                        order: -1;
                        background: transparent;
                        border: none;
                        border-radius: 0;
                        box-shadow: none;
                        margin: 0 0 10px 0;
                        padding: 0;
                        transition: none;
                    }
                    /* La fila de botones y la flecha se anclan justo debajo del
                       video (--video-h = offsetTop + offsetHeight en syncFranja). */
                    .player-modal.player-acoplado:not(.player-expandido) .player-top-controls,
                    .player-modal.player-acoplado:not(.player-expandido) .player-back-arrow {
                        bottom: auto !important;
                        top: calc(var(--video-h, 390px) + 10px) !important;
                    }
                    /* Espacio inferior reservado para la franja de controles debajo del video */
                    .player-modal.player-acoplado:not(.player-expandido) {
                        padding-bottom: var(--strip-h, 52px);
                    }
                    .player-modal.player-acoplado:not(.player-expandido) #side-vip-menu .vip-menu-header,
                    .player-modal.player-acoplado:not(.player-expandido) #floating-sources-btn {
                        display: none !important;
                    }
                    /* Fila horizontal compacta de servidores (estilo pastillas) */
                    .player-modal.player-acoplado:not(.player-expandido) #side-vip-menu #vip-menu-list {
                        display: flex;
                        flex-wrap: nowrap;
                        align-items: center;
                        gap: 8px;
                        overflow-x: auto;
                        scrollbar-width: none;
                        padding: 2px 0;
                    }
                    .player-modal.player-acoplado:not(.player-expandido) #side-vip-menu #vip-menu-list::-webkit-scrollbar {
                        display: none;
                    }
                    .player-modal.player-acoplado:not(.player-expandido) #side-vip-menu .stream-card-vip {
                        display: inline-flex;
                        align-items: center;
                        gap: 8px;
                        flex-shrink: 0;
                        padding: 7px 14px;
                        border-radius: 10px;
                        background: rgba(255, 255, 255, 0.05);
                        border: 1px solid rgba(255, 255, 255, 0.1);
                        margin: 0;
                        white-space: nowrap;
                        transition: background 0.15s, border-color 0.15s, color 0.15s;
                    }
                    .player-modal.player-acoplado:not(.player-expandido) #side-vip-menu .stream-card-vip:hover {
                        background: rgba(255, 255, 255, 0.1) !important;
                        border-color: rgba(255, 255, 255, 0.22) !important;
                        transform: none;
                        box-shadow: none;
                    }
                    .player-modal.player-acoplado:not(.player-expandido) #side-vip-menu .stream-card-vip.is-playing {
                        background: rgba(46, 204, 113, 0.12) !important;
                        border-color: #2ecc71 !important;
                    }
                    .player-modal.player-acoplado:not(.player-expandido) #side-vip-menu .vip-card-head {
                        margin: 0;
                        gap: 8px;
                        align-items: center;
                    }
                    .player-modal.player-acoplado:not(.player-expandido) #side-vip-menu .vip-provider {
                        font-size: 0.82rem;
                        font-weight: 700;
                        color: #d4d4d8;
                    }
                    .player-modal.player-acoplado:not(.player-expandido) #side-vip-menu .stream-card-vip.is-playing .vip-provider {
                        color: #2ecc71;
                    }
                    /* En la barra compacta ocultamos idioma/formato/externo para ahorrar espacio */
                    .player-modal.player-acoplado:not(.player-expandido) #side-vip-menu .vip-lang,
                    .player-modal.player-acoplado:not(.player-expandido) #side-vip-menu .vip-meta,
                    .player-modal.player-acoplado:not(.player-expandido) #side-vip-menu .vip-tag-external {
                        display: none !important;
                    }
                    .player-modal.player-acoplado:not(.player-expandido) #side-vip-menu .vip-tag {
                        padding: 2px 8px;
                        font-size: 0.66rem;
                        border-radius: 999px;
                        font-weight: 700;
                    }
                    .player-modal.player-acoplado:not(.player-expandido) #side-vip-menu .vip-tag-best {
                        background: rgba(0, 0, 0, 0.55);
                        color: #e4e4e7;
                        border: 1px solid rgba(46, 204, 113, 0.35);
                    }
                    @media (max-width: 600px) {
                        .player-modal.player-acoplado:not(.player-expandido) #side-vip-menu {
                            padding: 0 10px;
                            margin: 0 0 8px 0;
                        }
                        .player-modal.player-acoplado:not(.player-expandido) #side-vip-menu .stream-card-vip {
                            padding: 6px 11px;
                        }
                        .player-modal.player-acoplado:not(.player-expandido) #side-vip-menu .vip-provider {
                            font-size: 0.76rem;
                        }
                    }
                    .player-modal.player-acoplado .video-layout {
                        order: 0;
                    }
                }

                /* Panel CERRADO: se esconde de verdad. Antes se "guardaba" fuera del
                   recuadro (right:-300px) pero, si el reproductor no ocupa todo el
                   ancho de la ventana, se asomaba por el costado. */
                .side-vip-menu:not(.active) {
                    visibility: hidden;
                    pointer-events: none;
                }
                .side-vip-menu { transition: right 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275), visibility 0s linear 0.4s; }
                .side-vip-menu.active { transition: right 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275), visibility 0s; }
                /* En la pantalla de la película (acoplado) el panel no desliza: al
                   cerrar desaparece al instante. Si no, saltaba al costado y se
                   veía un rato antes de esconderse. */
                .player-modal.player-acoplado.player-expandido #side-vip-menu:not(.active) {
                    display: none !important;
                    transition: none !important;
                }

                /* Reproductor EXPANDIDO (o a pantalla completa): el panel de fuentes
                   ya no sale como barra lateral de alto completo ni aplastado
                   debajo del video. Es una tarjeta flotante arriba a la derecha,
                   justo bajo la fila de botones, con las fuentes en columnas.
                   Va después de las reglas del acoplado para ganarles. */
                @media (min-width: 601px) {
                    .player-modal.player-expandido #side-vip-menu,
                    .player-modal:not(.player-acoplado) #side-vip-menu {
                        position: fixed;
                        top: 68px; bottom: auto; left: auto; right: 16px;
                        width: min(560px, calc(100vw - 32px));
                        height: auto;
                        max-height: calc(100vh - 150px);
                        margin: 0; order: 0;
                        border: 1px solid rgba(255,255,255,0.12);
                        border-radius: 14px;
                        padding: 14px 16px 10px;
                        box-shadow: 0 12px 40px rgba(0,0,0,0.6);
                        opacity: 0; pointer-events: none;
                        transform: translateY(-8px);
                        transition: opacity 0.2s ease, transform 0.2s ease;
                    }
                    .player-modal.player-expandido #side-vip-menu.active,
                    .player-modal:not(.player-acoplado) #side-vip-menu.active {
                        position: fixed;
                        top: 68px; bottom: auto; left: auto; right: 16px;
                        width: min(560px, calc(100vw - 32px));
                        max-height: calc(100vh - 150px);
                        margin: 0; order: 0;
                        border: 1px solid rgba(255,255,255,0.12);
                        border-radius: 14px;
                        opacity: 1; pointer-events: auto;
                        transform: none;
                    }
                    .player-modal.player-expandido #side-vip-menu #vip-menu-list,
                    .player-modal:not(.player-acoplado) #side-vip-menu #vip-menu-list {
                        display: grid;
                        grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
                        column-gap: 14px;
                    }
                }

                /* ── Fila de servidor (selector de fuentes) ──
                   A pedido: sin caja (sin fondo/borde/radio) — lista plana con
                   solo una línea divisoria abajo. */
                .stream-card-vip {
                    background: transparent;
                    border: none;
                    border-bottom: 1px solid rgba(255,255,255,0.08);
                    border-radius: 0;
                    padding: 12px 4px;
                    margin-bottom: 0;
                    cursor: pointer;
                    text-align: left;
                    transition: background 0.15s ease, transform 0.15s ease;
                }
                .stream-card-vip:hover {
                    background: rgba(255,255,255,0.04);
                }
                .stream-card-vip.is-playing {
                    background: rgba(46,204,113,0.06);
                }
                .stream-card-vip.is-playing .vip-provider {
                    color: var(--vip-accent, #2ECC71);
                }
                .vip-card-head {
                    display: flex; align-items: center; justify-content: space-between;
                    flex-wrap: wrap; /* si el nombre + etiqueta no caben, la etiqueta baja */
                    gap: 4px 8px; margin-bottom: 4px;
                }
                .vip-provider {
                    color: #fff; font-size: 0.85rem; font-weight: 800; letter-spacing: 0.3px;
                    white-space: nowrap; flex-shrink: 0; /* el nombre nunca se corta con "…" */
                }
                .vip-lang { color: #9a9aa2; font-size: 0.7rem; font-weight: 600; margin-bottom: 8px; }
                .vip-meta { display: flex; gap: 5px; align-items: center; flex-wrap: wrap; }
                .vip-chip {
                    background: rgba(255,255,255,0.08); color: #ddd;
                    padding: 2px 7px; border-radius: 4px; font-size: 0.58rem; font-weight: 700;
                }
                .vip-chip-green { background: rgba(46,204,113,0.12); color: #2ecc71; }
                .vip-chip-blue  { background: rgba(52,152,219,0.12); color: #3498db; }
                .vip-chip-plain { font-size: 0.58rem; color: #888; font-weight: 500; }
                .vip-tag {
                    flex-shrink: 0; padding: 2px 7px; border-radius: 4px;
                    font-size: 0.55rem; font-weight: 900; letter-spacing: 0.5px; white-space: nowrap;
                }
                .vip-tag-crown   { background: #FF6600; color: #fff; }
                .vip-tag-official{ background: rgba(0,242,255,0.15); color: #00f2ff; border: 1px solid rgba(0,242,255,0.3); }
                .vip-tag-best    { background: rgba(255,102,0,0.15); color: #FF6600; border: 1px solid rgba(255,102,0,0.3); }
                .vip-tag-playing { background: #2ECC71; color: #062; }
                .vip-admin-actions { display: flex; gap: 6px; margin-top: 10px; padding-top: 10px; border-top: 1px solid rgba(255,255,255,0.06); }
                .vip-admin-btn {
                    background: rgba(0,0,0,0.4); border: 1px solid var(--btn-color, #FF6600);
                    color: var(--btn-color, #FF6600); border-radius: 8px;
                    width: 32px; height: 32px; display: flex; align-items: center; justify-content: center;
                    cursor: pointer; font-size: 0.95rem; transition: transform 0.15s ease, background 0.15s ease;
                }
                .vip-admin-btn:hover { transform: scale(1.1); background: rgba(255,255,255,0.06); }

                .compact-sidebar { width: 180px !important; font-size: 11px; }
                .sidebar-ad-space { margin-top: auto; background: rgba(255,102,0,0.1); border: 1px dashed var(--primary); padding: 10px; text-align: center; border-radius: 8px; font-weight: bold; font-size: 10px; color: var(--primary); }

                @keyframes fadeIn { from { opacity: 0; transform: translateY(20px); } to { opacity: 1; transform: translateY(0); } }

                .series-selectors {
                    background: rgba(255,255,255,0.03);
                    border: 1px solid rgba(255,255,255,0.08);
                    border-radius: 18px;
                    padding: 15px;
                    margin-bottom: 20px;
                    display: flex;
                    gap: 15px;
                    backdrop-filter: blur(10px);
                }
                .selva-select-wrapper {
                    flex: 1;
                    position: relative;
                }
                .selva-select-wrapper label {
                    font-size: 10px;
                    color: var(--primary);
                    font-weight: 900;
                    text-transform: uppercase;
                    letter-spacing: 1.5px;
                    margin-bottom: 8px;
                    display: block;
                    opacity: 0.8;
                }
                .selva-custom-select {
                    width: 100%;
                    background: #0a0a0a;
                    color: #fff;
                    border: 1px solid #333;
                    padding: 12px 15px;
                    border-radius: 12px;
                    font-size: 14px;
                    font-weight: 600;
                    outline: none;
                    cursor: pointer;
                    transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
                    appearance: none;
                    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24' fill='none' stroke='%23FF7A00' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'%3E%3C/polyline%3E%3C/svg%3E");
                    background-repeat: no-repeat;
                    background-position: right 12px center;
                    background-size: 18px;
                }
                .selva-custom-select:hover {
                    border-color: var(--primary);
                    box-shadow: 0 0 15px rgba(255,102,0,0.2);
                    transform: translateY(-2px);
                }
                .selva-custom-select:focus {
                    border-color: var(--primary);
                }
            `;
            document.head.appendChild(style);
        }
        // El Spinner se apaga cuando el iframe carga
        const iframe = document.getElementById('player-iframe');
        if (iframe) {
            iframe.onload = () => {
                const loader = document.getElementById('player-loader');
                if (loader) {
                    loader.style.opacity = '0';
                    setTimeout(() => loader.style.display = 'none', 500);
                }

                // Intento heurístico de detección de errores por Cross-Origin (Si el iframe está en blanco por bloqueo)
                const chequearBloqueo = () => {
                    try {
                        // Si el servidor se niega a conectar por sandbox/x-frame-options, el título interno o el body estarán vacíos
                        // Muchos navegadores modernos bloquean directamente el acceso y lanzan una DOMException
                        // Atrapamos la DOMException en el catch como indicador de que el iframe CARGÓ, pero de un origen externo exitoso.
                        // Si el iframe está "en blanco" por bloqueo del navegador (CORS/Sandbox estricto en la misma ventana), a veces no lanza error sino que queda accesible pero vacío.
                        const iframeWindow = iframe.contentWindow;
                        if (iframeWindow && iframeWindow.document && iframe.style.display !== 'none' && iframeWindow.document.body.innerHTML.length < 50) {
                            // Sospechoso de bloqueo de Sandbox.
                            this.handlePlayerError();
                        }
                    } catch (error) {
                        // DOMException por Cross-Origin significa que el sitio externo cargó correctamente y protegió su DOM.
                        // Esto es lo que queremos que pase. Significa que hay contenido.
                    }
                };

                // OJO Vimeus: a diferencia de los demás proveedores, mete su reproductor adentro
                // por JS DESPUÉS de que la página ya cargó (no viene armado desde el onload), y
                // encima tiene CORS habilitado a propósito (ver fetchVimeusSource) — así que su
                // HTML siempre se puede leer sin DOMException. Juzgarlo al toque del onload
                // confundía "todavía no terminó de armarse" con "bloqueado", y saltaba de servidor
                // pese a que Vimeus ya estaba cargando bien (o reproduciendo) — reportado como
                // "dice que no está disponible y cambia de servidor pese a que ya reproducía".
                // Se le da un respiro para que termine de armarse antes de juzgarlo — pero SIN
                // desactivar el chequeo del todo, porque un Vimeus realmente muerto (sin video de
                // verdad detrás) también existe y tiene que poder saltar a otro servidor igual.
                // El respiro tiene que ser más largo que los ~10s de publicidad que Vimeus mete
                // antes del video real: con menos que eso, el body seguía viéndose "corto" durante
                // el anuncio y el chequeo saltaba de servidor en plena publicidad, no por bloqueo.
                if (this.streamActual?.providerName === 'Vimeus') {
                    const streamAlCargar = this.streamActual;
                    setTimeout(() => {
                        // Si para cuando pasó el respiro ya cambió de fuente (a mano, por auto-upgrade
                        // de otra, o por episodio), no tiene sentido juzgar un iframe que ya no es el activo.
                        if (this.streamActual === streamAlCargar) chequearBloqueo();
                    }, 12000);
                } else {
                    chequearBloqueo();
                }
            };

            // OnError nativo (Rara vez dispara para iframes cors, pero es bueno tenerlo)
            iframe.onerror = () => {
                this.handlePlayerError();
            };
        }
    },

    // Un embed puede morir de dos formas y las dos dejaban la pantalla en negro
    // para siempre, porque este rescate estaba vacío y había que cambiar de
    // servidor a mano: el servidor no responde (FlixLatam se cuelga a ratos) o
    // responde pero no tiene el título (devuelve un JSON de error en vez del
    // reproductor). Aquí saltamos solos a la siguiente fuente de la lista.
    handlePlayerError() {
        this.siguienteFuente(this.streamActual);
    },

    // Si el iframe no termina de cargar a tiempo, damos la fuente por muerta.
    // Un embed vivo entrega su HTML en un par de segundos; los que fallan se
    // quedan colgados mucho más que esto.
    ESPERA_FUENTE_MS: 15000,

    vigilarCarga(iframe, stream) {
        clearTimeout(this._vigilante);
        if (!iframe) return;

        let cargo = false;
        iframe.onload = () => {
            cargo = true;
            clearTimeout(this._vigilante);
            const loader = document.getElementById('player-loader');
            if (loader) {
                loader.style.opacity = '0';
                setTimeout(() => loader.style.display = 'none', 500);
            }
        };
        iframe.onerror = () => this.siguienteFuente(stream);

        this._vigilante = setTimeout(() => {
            if (!cargo) this.siguienteFuente(stream);
        }, this.ESPERA_FUENTE_MS);
    },

    siguienteFuente(fallida) {
        clearTimeout(this._vigilante);
        if (!fallida) return;

        const lista = this.lastScrapedStreams || [];
        const siguiente = lista[lista.indexOf(fallida) + 1];

        if (!siguiente) {
            const startScreen = document.getElementById('player-start-screen');
            const msgEl = document.getElementById('vip-status-msg');
            if (startScreen) startScreen.style.display = 'flex';
            if (msgEl) msgEl.innerHTML = '<span style="color:#e74c3c;">⚠️ Ningún servidor respondió. Probá de nuevo en un rato.</span>';
            return;
        }

        if (window.showToast) {
            // FlixLatam en particular se reportó fallando con datos móviles
            // pero no con wifi (no confirmado del lado del servidor — se vio
            // igual de inestable en ambos casos en las pruebas — pero como se
            // repitió, mejor avisar por si el usuario puede probar con wifi).
            const pistaMovil = fallida.providerName === 'FlixLatam' && window.innerWidth <= 1023
                ? ' Si estás con datos móviles, probá con wifi.'
                : '';
            window.showToast(`⚠️ ${fallida.providerName || 'El servidor'} no cargó.${pistaMovil} Probando ${siguiente.providerName || 'otro'}…`, 'info');
        }
        this.handleExternalStream(siguiente);
    },

    /**
     * Abre el reproductor con el contenido seleccionado.
     */
    async open(movie) {
        // Título nuevo = arrancamos otra vez por el mejor servidor, no por el último
        // elegido — salvo que el admin haya fijado un servidor preferido para este
        // título (movie.preferredProvider), en cuyo caso arrancamos por ese.
        if (this.currentPlayerMovie?.id !== movie?.id) {
            this.preferredProvider = movie?.preferredProvider || null;
        }
        // Título nuevo = nadie eligió nada a mano todavía en ESTA película.
        this._fuenteElegidaAMano = false;
        // Título nuevo = todavía no sabemos si tiene enlace propio del admin.
        // Cuando lo tiene, Vimeus/DiPelis se suman como alternativas pero NO
        // se ponen delante ni pisan la reproducción (el enlace prioritario
        // manda salvo que muera, y ahí el rescate salta solo a la siguiente).
        this._oficialManda = false;
        this.currentPlayerMovie = movie;
        // Arrancamos sin fuente en curso: el about:blank de más abajo dispara un
        // load y, con una fuente vieja aquí, el rescate saltaba al servidor
        // siguiente del título anterior.
        clearTimeout(this._vigilante);
        this.streamActual = null;
        this.init();
        this.setRobotsShield(true);
        const modal = document.getElementById('player-modal');
        modal.style.display = 'flex';

        // En escritorio, si venimos de la ficha, el player se acopla junto a la
        // información en vez de taparla. Se mueve ANTES de cargar la fuente: mover
        // un iframe en el DOM lo recarga, y así evitamos el doble arranque.
        this.acoplar();

        // Acoplado la página sigue siendo navegable; a pantalla completa no.
        document.body.style.overflow = this.estaAcoplado() ? '' : 'hidden';

        // Aviso de doble toque/clic para pantalla completa (ambas vistas).
        this.mostrarAvisoPantalla();

        // Ruta única #detail/slug: abrir el player NO toca la URL. "Atrás" del
        // navegador sale de la ficha (a home/browse); para cerrar solo el
        // player y quedarse en la info está la X (window.closePlayer).

        // Check if Admin
        const isAdmin = localStorage.getItem('selva_admin_auth') === 'true';
        const adminPanel = document.getElementById('admin-only-panel');
        const adminAppBtn = document.getElementById('admin-approve-player-btn');
        const adminWaitBtn = document.getElementById('admin-wait-player-btn');
        const manualInput = document.getElementById('admin-manual-link-input');
        
        if (adminPanel) adminPanel.style.display = isAdmin ? 'flex' : 'none';
        if (manualInput) manualInput.value = movie.embed || '';

        if (adminAppBtn) {
            adminAppBtn.style.display = (isAdmin && (movie.status === 'review' || movie.status === 'waiting')) ? 'block' : 'none';
        }
        
        if (adminWaitBtn) {
            adminWaitBtn.style.display = (isAdmin && movie.status !== 'waiting') ? 'block' : 'none';
        }

        // Reset elements
        const iframe = document.getElementById('player-iframe');
        const nativeContainer = document.getElementById('native-player-container');
        const nativePlayer = document.getElementById('native-video-player');
        const loader = document.getElementById('player-loader');
        const startScreen = document.getElementById('player-start-screen');

        if (iframe) { iframe.src = 'about:blank'; iframe.style.display = 'none'; }
        if (nativeContainer) nativeContainer.style.display = 'none';
        if (nativePlayer) nativePlayer.pause();
        if (startScreen) startScreen.style.display = 'none';

        const dynamicSources = document.getElementById('vip-dynamic-container');
        if (dynamicSources) dynamicSources.style.display = 'none';

        this.renderControls();

        // Series: se siembran los selectores con el capítulo pedido (ruta o historial)
        // y la reproducción arranca YA. Antes se hacía `await` a TMDB (hasta 7 s) y
        // el video no salía hasta que respondía; ahora temporadas/títulos llegan
        // en segundo plano y llenan el panel de episodios cuando estén.
        const isSeries = ['series', 'tv', 'anime'].includes(movie.type);
        if (isSeries) {
            this._sembrarSelectores(movie);
            if (movie.tmdbId) this.loadSeriesMetadata(movie.tmdbId);
        }

        // ⚡ RUTA RÁPIDA (series): si el admin cargó un link manual para este
        // capítulo puntual (T{season}E{episode}) en el editor de episodios,
        // ese link manda por encima de movie.embed (que para series es un
        // único link genérico igual para todos los capítulos) y de las
        // fuentes públicas.
        if (isSeries) {
            const sEl = document.getElementById('selva-season');
            const eEl = document.getElementById('selva-episode');
            const season = sEl ? (parseInt(sEl.value) || 1) : 1;
            const episode = eEl ? (parseInt(eEl.value) || 1) : 1;
            const episodeOverride = this.getEpisodeOverride(movie, season, episode);
            if (episodeOverride) {
                if (loader) loader.style.display = 'none';
                const oficial = {
                    title: "Servidor Oficial",
                    name: "🌐 Source Directo (Cloud)",
                    url: this.limpiarEmbed(episodeOverride),
                    infoHash: null,
                    isPublic: true,
                    lang: 'propio'
                };
                this._oficialManda = true;
                const publicas = this.buildPublicStreams('series');
                this.lastScrapedStreams = [oficial, ...publicas];
                this.currentEpisodeId = `s${season}e${episode}`;
                this.currentEpisodeLabel = `T${season} E${episode}`;
                this._marcarVisto(movie, season, episode);
                if (typeof window.markWatchingEpisode === 'function') {
                    window.markWatchingEpisode(movie, season, episode, this.currentEpisodeLabel);
                }
                this.handleExternalStream(oficial);
                this.renderControls();
                return;
            }
        }

        // ⚡ RUTA RÁPIDA: Si la película tiene enlaces propios activos (videoLinks o embed legacy), reproducir YA
        const enlacesPropiosActivos = Array.isArray(movie.videoLinks)
            ? movie.videoLinks.filter(l => l && l.active !== false && l.url && l.url.trim())
            : [];

        if (enlacesPropiosActivos.length > 0 || movie.embed) {
            console.log("💎 Enlace(s) propio(s) detectado(s) — reproducción inmediata");
            if (loader) loader.style.display = 'none';

            const oficiales = enlacesPropiosActivos.length > 0
                ? enlacesPropiosActivos.map((l, i) => ({
                    title: l.label || `Servidor ${i + 1}`,
                    name: `🌐 ${l.label || `Servidor ${i + 1}`}`,
                    providerName: l.label || `Servidor ${i + 1}`,
                    url: this.limpiarEmbed(l.url),
                    infoHash: null,
                    isPublic: true,
                    lang: 'propio'
                }))
                : [{
                    title: "Servidor Oficial",
                    name: "🌐 Source Directo (Cloud)",
                    providerName: "Oficial",
                    url: this.limpiarEmbed(movie.embed),
                    infoHash: null,
                    isPublic: true,
                    lang: 'propio'
                }];

            this._oficialManda = true;
            const tipo = ['series', 'tv', 'anime'].includes(movie.type) ? 'series' : 'movie';
            const publicas = this.buildPublicStreams(tipo);
            this.lastScrapedStreams = [...oficiales, ...publicas];

            this.handleExternalStream(oficiales[0]);
            this.renderControls();
            return; // ✅ Reproducción directa — no interrumpir con scraping
        }

        // 🔍 SIN EMBED: Mostrar loader y buscar fuentes
        if (loader) {
            loader.style.display = 'flex';
            loader.innerHTML = `
                <div class="loader-logo">SELVAMOV</div>
                <div class="loader-text">Buscando señales VIP...</div>
                <div class="spinner-tropical"></div>
            `;
        }

        const id = movie.imdbId || movie.tmdbId;
        // OJO: tenía que incluir 'anime' (y 'tv' por datos legacy) igual que
        // `isSeries` más arriba -- sin esto, loadDebridAuto recibía
        // queryType='movie' para animes sin embed directo, y tanto los
        // selectores de temporada/episodio como el link manual por capítulo
        // (getEpisodeOverride) quedaban sin efecto para ese título.
        const type = ['series', 'tv', 'anime'].includes(movie.type) ? 'series' : 'movie';
        if (id) {
            // loadDebridAuto decide solo: admin escanea la selva, visitante va directo
            // a las fuentes públicas (MoviesAPI, Embed.su, VidSrc...).
            this.loadDebridAuto(id, type);
        } else {
            // Sin embed y sin id de TMDB/IMDb no hay nada que buscar
            if (loader) loader.style.display = 'none';
            if (startScreen) {
                startScreen.style.display = 'flex';
                const msgEl = document.getElementById('vip-status-msg');
                if (msgEl) msgEl.innerHTML = '<span style="color:#e74c3c;">⚠️ Contenido no disponible en este momento.</span>';
            }
        }
    },
    // ── Selector de capítulos v2 ─────────────────────────────────────────
    // Los <select id="selva-season|selva-episode"> siguen existiendo (ocultos) como
    // fuente de verdad: medio Player.js los lee. La interfaz visible es la barra
    // "‹ T1 · E3 ›" + el panel de episodios (lista con miniatura y título).
    _tv: null,          // { id, seasons:[{n,count,name}], eps:{[n]:[{n,name,still,rt,ov}]}, _pend:{} }
    _tvError: false,
    _epTimer: null,
    _panelSeason: null,
    _panelRange: 0,

    async _tmdb(path, extra = '') {
        const key = import.meta.env.VITE_TMDB_KEY || '15d2ea6d0dc1d476efbca3eba2b9bbfb';
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 7000);
        try {
            const r = await fetch(`https://api.themoviedb.org/3${path}?api_key=${key}&language=es-PE${extra ? '&' + extra : ''}`, { signal: controller.signal });
            if (!r.ok) throw new Error('TMDB ' + r.status);
            return await r.json();
        } finally {
            clearTimeout(timeoutId);
        }
    },

    _leerCacheTv(id) {
        try {
            const raw = localStorage.getItem('selva_tv_v2_' + id);
            if (!raw) return null;
            const c = JSON.parse(raw);
            if (!c || Date.now() - c.at > 7 * 24 * 3600 * 1000) return null;
            return { id, seasons: c.seasons, eps: c.eps || {}, _pend: {} };
        } catch (e) { return null; }
    },

    _guardarCacheTv(meta) {
        try {
            const txt = JSON.stringify({ at: Date.now(), seasons: meta.seasons, eps: meta.eps });
            if (txt.length < 500000) localStorage.setItem('selva_tv_v2_' + meta.id, txt);
        } catch (e) { /* cuota llena o modo privado: se sigue sin caché */ }
    },

    _compactarEps(lista) {
        return (lista || []).map(e => ({
            n: e.episode_number,
            name: e.name || '',
            still: e.still_path || '',
            rt: e.runtime || 0,
            ov: (e.overview || '').slice(0, 180)
        }));
    },

    async loadSeriesMetadata(tmdbId) {
        this._tvError = false;
        const inicial = parseInt(document.getElementById('selva-season')?.value) || 1;

        let meta = this._leerCacheTv(tmdbId);
        if (!meta) {
            try {
                // Una sola llamada trae la ficha + los episodios de la temporada
                // que se está viendo (append_to_response).
                const d = await this._tmdb(`/tv/${tmdbId}`, `append_to_response=season/${inicial}`);
                meta = {
                    id: tmdbId,
                    seasons: (d.seasons || [])
                        .filter(t => t.season_number > 0 && (t.episode_count > 0 || t.season_number === inicial))
                        .map(t => ({ n: t.season_number, count: t.episode_count || 0, name: t.name || `Temporada ${t.season_number}` })),
                    eps: {},
                    _pend: {}
                };
                if (d['season/' + inicial]) meta.eps[inicial] = this._compactarEps(d['season/' + inicial].episodes);
                this._guardarCacheTv(meta);
            } catch (e) {
                console.warn('❌ No se pudo cargar la info de la serie:', e.message || e);
                if (this.currentPlayerMovie?.tmdbId == tmdbId) { this._tv = null; this._tvError = true; this.syncEpisodeUi(); }
                return;
            }
        }

        // Si mientras tanto se abrió OTRA serie, esta respuesta ya no importa.
        if (this.currentPlayerMovie?.tmdbId != tmdbId) return;
        this._tv = meta;
        this.syncEpisodeUi();
        if (document.getElementById('selva-ep-panel')?.classList.contains('open')) this.renderPanelEpisodios();
    },

    async cargarTemporada(n) {
        const meta = this._tv;
        if (!meta) return null;
        if (meta.eps[n]) return meta.eps[n];
        if (meta._pend[n]) return meta._pend[n];
        meta._pend[n] = this._tmdb(`/tv/${meta.id}/season/${n}`)
            .then(d => {
                meta.eps[n] = this._compactarEps(d.episodes);
                this._guardarCacheTv(meta);
                return meta.eps[n];
            })
            .catch(() => null)
            .finally(() => { delete meta._pend[n]; });
        return meta._pend[n];
    },

    _fijarSelect(sel, valor) {
        if (!sel) return;
        if (![...sel.options].some(o => o.value == valor)) {
            sel.insertAdjacentHTML('beforeend', `<option value="${valor}">${valor}</option>`);
        }
        sel.value = String(valor);
    },

    _epActual() {
        return {
            s: parseInt(document.getElementById('selva-season')?.value) || 1,
            e: parseInt(document.getElementById('selva-episode')?.value) || 1
        };
    },

    _sembrarSelectores(movie) {
        this._fijarSelect(document.getElementById('selva-season'), movie.resumeSeason || 1);
        this._fijarSelect(document.getElementById('selva-episode'), movie.resumeEpisode || 1);
        if (this._tv && this._tv.id != movie.tmdbId) this._tv = null;
        this._tvError = false;
        this._panelSeason = null;
        this.syncEpisodeUi();
    },

    _cuentaTemporada(n) {
        const t = this._tv?.seasons.find(x => x.n === n);
        return t ? (this._tv.eps[n]?.length || t.count) : 0;
    },

    // Refresca etiqueta, flechas y la URL (#detail/slug/s2e5) con el capítulo actual.
    syncEpisodeUi() {
        const { s, e } = this._epActual();
        const label = document.getElementById('selva-ep-label');
        if (label) label.textContent = `T${s} · E${e}`;

        const total = this._cuentaTemporada(s);
        const ultimaTemp = this._tv ? this._tv.seasons[this._tv.seasons.length - 1]?.n : null;
        const prev = document.getElementById('selva-ep-prev');
        const next = document.getElementById('selva-ep-next');
        if (prev) prev.disabled = (e <= 1 && (!this._tv || s <= (this._tv.seasons[0]?.n || 1)));
        if (next) next.disabled = !!(this._tv && total && e >= total && s >= ultimaTemp);

        const movie = this.currentPlayerMovie;
        if (movie && ['series', 'tv', 'anime'].includes(movie.type)) {
            movie.resumeSeason = s;
            movie.resumeEpisode = e;
            const h = window.location.hash;
            if (h.startsWith('#detail/')) {
                const slug = h.slice(8).split('/')[0];
                const nuevo = `#detail/${slug}/s${s}e${e}`;
                if (h !== nuevo) history.replaceState(null, '', nuevo);
            }
        }
    },

    // Cambia de capítulo. La UI responde al instante; la búsqueda de fuente se
    // dispara recién cuando dejás de tocar (varios "siguiente" seguidos no
    // lanzan varias cargas a la vez).
    irAEpisodio(s, e) {
        this._fijarSelect(document.getElementById('selva-season'), s);
        this._fijarSelect(document.getElementById('selva-episode'), e);
        this.syncEpisodeUi();
        this._panelSeason = s;
        clearTimeout(this._epTimer);
        this._epTimer = setTimeout(() => this.updateFromSelectors(), 350);
    },

    siguienteEpisodio(dir = 1) {
        const { s, e } = this._epActual();
        const total = this._cuentaTemporada(s);
        const temps = this._tv?.seasons || [];
        if (dir > 0) {
            if (!total || e < total) return this.irAEpisodio(s, e + 1);
            const sig = temps.find(t => t.n > s);
            if (sig) return this.irAEpisodio(sig.n, 1);
            if (window.showToast) window.showToast('Ese es el último episodio 🌴', 'info');
        } else {
            if (e > 1) return this.irAEpisodio(s, e - 1);
            const ant = [...temps].reverse().find(t => t.n < s);
            if (ant) {
                const cuenta = this._cuentaTemporada(ant.n) || ant.count || 1;
                return this.irAEpisodio(ant.n, cuenta);
            }
            if (window.showToast) window.showToast('Ese es el primer episodio 🌴', 'info');
        }
    },

    _marcarVisto(movie, season, episode) {
        try {
            const k = 'selva_vistos_' + movie.id;
            const set = new Set(JSON.parse(localStorage.getItem(k) || '[]'));
            set.add(`s${season}e${episode}`);
            localStorage.setItem(k, JSON.stringify([...set].slice(-1500)));
        } catch (e) { /* sin storage no pasa nada */ }
    },

    _vistos(movie) {
        try { return new Set(JSON.parse(localStorage.getItem('selva_vistos_' + movie.id) || '[]')); }
        catch (e) { return new Set(); }
    },

    _asegurarPanel() {
        let panel = document.getElementById('selva-ep-panel');
        if (panel) return panel;
        panel = document.createElement('div');
        panel.id = 'selva-ep-panel';
        panel.className = 'selva-ep-panel';
        panel.setAttribute('role', 'dialog');
        panel.setAttribute('aria-label', 'Episodios');
        panel.innerHTML = `
            <div class="selva-ep-backdrop" data-close></div>
            <div class="selva-ep-sheet">
                <div class="selva-ep-head">
                    <strong id="selva-ep-title">Episodios</strong>
                    <button class="selva-ep-close" data-close data-tvnav aria-label="Cerrar">&times;</button>
                </div>
                <div class="selva-ep-seasons" id="selva-ep-seasons"></div>
                <div class="selva-ep-ranges" id="selva-ep-ranges"></div>
                <div class="selva-ep-list" id="selva-ep-list"></div>
            </div>`;
        // Un solo listener por delegación: no se ata uno por cada fila.
        panel.addEventListener('click', (ev) => {
            const t = ev.target.closest('[data-close],[data-season],[data-range],[data-ep],[data-retry]');
            if (!t) return;
            if (t.hasAttribute('data-close')) return this.cerrarPanelEpisodios();
            if (t.dataset.season) { this._panelSeason = parseInt(t.dataset.season); this._panelRange = 0; return this.renderPanelEpisodios(); }
            if (t.dataset.range) { this._panelRange = parseInt(t.dataset.range); return this.renderPanelEpisodios(true); }
            if (t.hasAttribute('data-retry')) {
                const id = this.currentPlayerMovie?.tmdbId;
                return id ? this.loadSeriesMetadata(id) : null;
            }
            if (t.dataset.ep) {
                this.irAEpisodio(this._panelSeason || this._epActual().s, parseInt(t.dataset.ep));
                this.cerrarPanelEpisodios();
            }
        });
        document.body.appendChild(panel);
        return panel;
    },

    abrirPanelEpisodios() {
        const panel = this._asegurarPanel();
        const { s, e } = this._epActual();
        this._panelSeason = s;
        this._panelRange = Math.floor((e - 1) / 50);
        document.getElementById('selva-ep-title').textContent = this.currentPlayerMovie?.title || 'Episodios';
        panel.classList.add('open');
        this.renderPanelEpisodios(true);
        setTimeout(() => panel.querySelector('.is-current')?.focus({ preventScroll: true }), 60);
    },

    cerrarPanelEpisodios() {
        const panel = document.getElementById('selva-ep-panel');
        if (!panel || !panel.classList.contains('open')) return;
        panel.classList.remove('open');
        document.getElementById('selva-ep-open')?.focus();
    },

    async renderPanelEpisodios(centrar = false) {
        const panel = document.getElementById('selva-ep-panel');
        if (!panel || !panel.classList.contains('open')) return;
        const movie = this.currentPlayerMovie;
        const cur = this._epActual();
        const sel = this._panelSeason || cur.s;
        const meta = this._tv;
        const esc = (t) => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
        const esqueleto = Array.from({ length: 6 }, () => '<div class="selva-ep-row skeleton"></div>').join('');

        // Chips de temporada (solo si hay más de una)
        const chips = document.getElementById('selva-ep-seasons');
        const temps = meta?.seasons || [];
        chips.style.display = temps.length > 1 ? 'flex' : 'none';
        chips.innerHTML = temps.map(t =>
            `<button class="selva-chip${t.n === sel ? ' active' : ''}" data-season="${t.n}" data-tvnav>Temporada ${t.n}</button>`).join('');

        const lista = document.getElementById('selva-ep-list');
        const ranges = document.getElementById('selva-ep-ranges');

        if (!meta) {
            ranges.style.display = 'none';
            lista.innerHTML = (this._tvError || !movie?.tmdbId)
                ? `<div class="selva-ep-msg">No pudimos traer la lista de episodios.<br>
                       ${movie?.tmdbId ? '<button class="selva-chip active" data-retry data-tvnav>Reintentar</button><br><br>' : ''}
                       Igual podés usar ‹ › para pasar de capítulo.</div>`
                : esqueleto;
            return;
        }

        let eps = meta.eps[sel];
        if (!eps) {
            lista.innerHTML = esqueleto;
            ranges.style.display = 'none';
            eps = await this.cargarTemporada(sel);
            if (this._panelSeason !== sel) return; // cambió de temporada mientras cargaba
        }
        if (!eps || !eps.length) {
            const count = this._cuentaTemporada(sel) || 24;
            eps = Array.from({ length: count }, (_, i) => ({ n: i + 1, name: `Episodio ${i + 1}`, still: '', rt: 0, ov: '' }));
        }

        // Series largas (anime de 1000 caps): se muestran de a 50, con rangos arriba.
        const POR_TANDA = 50;
        const tandas = Math.ceil(eps.length / POR_TANDA);
        if (this._panelRange >= tandas) this._panelRange = 0;
        ranges.style.display = tandas > 1 ? 'flex' : 'none';
        ranges.innerHTML = tandas > 1 ? Array.from({ length: tandas }, (_, k) => {
            const a = k * POR_TANDA + 1, b = Math.min((k + 1) * POR_TANDA, eps.length);
            return `<button class="selva-chip small${k === this._panelRange ? ' active' : ''}" data-range="${k}" data-tvnav>${a}–${b}</button>`;
        }).join('') : '';

        const vistos = this._vistos(movie);
        const desde = this._panelRange * POR_TANDA;
        lista.innerHTML = eps.slice(desde, desde + POR_TANDA).map(ep => {
            const actual = (sel === cur.s && ep.n === cur.e);
            const visto = vistos.has(`s${sel}e${ep.n}`);
            const img = ep.still
                ? `<img src="https://image.tmdb.org/t/p/w300${ep.still}" alt="" loading="lazy" decoding="async">`
                : '';
            const detalle = [ep.rt ? `${ep.rt} min` : '', actual ? '▶ Reproduciendo' : (visto ? '✓ Visto' : '')].filter(Boolean).join(' · ');
            return `<button class="selva-ep-row${actual ? ' is-current' : ''}${visto ? ' is-seen' : ''}" data-ep="${ep.n}" data-tvnav>
                <span class="selva-ep-thumb">${img}<i>${ep.n}</i></span>
                <span class="selva-ep-info">
                    <b>${ep.n}. ${esc(ep.name || 'Episodio ' + ep.n)}</b>
                    ${detalle ? `<small>${detalle}</small>` : ''}
                    ${ep.ov ? `<em>${esc(ep.ov)}</em>` : ''}
                </span>
            </button>`;
        }).join('');

        if (centrar) lista.querySelector('.is-current')?.scrollIntoView({ block: 'center' });
    },

    updateFromSelectors() {
        const s = document.getElementById('selva-season')?.value || 1;
        const e = document.getElementById('selva-episode')?.value || 1;
        const activeBtn = document.querySelector('.server-btn.active');
        const server = activeBtn ? activeBtn.dataset.server : (localStorage.getItem('selva_pref_lang') === 'english' ? 'english-1' : 'latino-1');
        this.updateServer(server, s, e);
    },



    updateServer(serverKey, season = 1, episode = 1) {
        const loader = document.getElementById('player-loader');
        if (loader) {
            loader.style.display = 'flex';
            loader.style.opacity = '1';
            loader.innerHTML = `
                <div class="loader-logo">SELVAMOV</div>
                <div class="loader-text">Explorando la selva...</div>
                <div class="spinner-tropical"></div>
            `;
        }
        
        const nativePlayer = document.getElementById('native-video-player');
        if (nativePlayer) nativePlayer.pause();
        
        // Auto-scan para la nueva temporada/episodio
        this.loadDebridAuto();
    },

    setPreference(lang) {
        localStorage.setItem('selva_pref_lang', lang);
        const s = document.getElementById('selva-season')?.value || 1;
        const e = document.getElementById('selva-episode')?.value || 1;

        // Re-cargar el servidor actual con la nueva preferencia de idioma
        const activeBtn = document.querySelector('.server-btn.active');
        const currentServer = activeBtn ? activeBtn.dataset.server : 'latino-1';

        this.updateServer(currentServer, s, e);
        this.renderControls();
    },

    updateDownloadBtn(url) {
        const btn = document.getElementById('selva-download-btn');
        if (!btn) return;

        const isDirectFile = /\.(mp4|mkv|avi|webm|mov|m3u8)(\?.*)?$/i.test(url);
        if (isDirectFile) {
            btn.href = url;
            btn.setAttribute('download', this.currentPlayerMovie.title || 'video');
            btn.innerHTML = '⬇️ Descargar';
            btn.style.display = 'inline-flex';
        } else if (url) {
            btn.href = url;
            btn.removeAttribute('download');
            btn.innerHTML = '🔗 Abrir Link';
            btn.style.display = 'inline-flex';
        } else {
            btn.style.display = 'none';
        }
    },

    refreshState() {
        const s = document.getElementById('selva-season')?.value || 1;
        const e = document.getElementById('selva-episode')?.value || 1;
        this.renderControls();
    },

    // Mide el video y la fila de botones para que ésta quede pegada bajo el video
    // y el panel de fuentes (siempre visible) debajo de ella, sin taparla. En
    // ventana angosta los botones se parten en 2 filas, de ahí que se mida.
    syncFranja() {
        const layout = document.querySelector('#player-modal .video-layout');
        const modal = layout?.closest('.player-modal');
        if (!modal) return;
        modal.style.setProperty('--video-h', (layout.offsetTop + layout.offsetHeight) + 'px');
        const franja = document.getElementById('player-top-controls');
        if (franja) modal.style.setProperty('--strip-h', (franja.offsetHeight + 18) + 'px');
    },

    toggleVipMenu() {
        const menu = document.getElementById('side-vip-menu');
        if (menu) menu.classList.toggle('active');
        this.syncFranja();
        // Solo actualiza la lista VIP, no re-dibuja los controles completos
        this.renderVipMenuList();
        // Al abrir con teclado/control: dejar el foco en la primera fuente para
        // poder recorrerlas con las flechas y elegir con Enter.
        if (menu && menu.classList.contains('active')) {
            setTimeout(() => document.querySelector('#vip-menu-list .stream-card-vip')?.focus(), 60);
        } else {
            document.getElementById('floating-sources-btn')?.focus();
        }
    },

    renderVipMenuList() {
        const vipMenuList = document.getElementById('vip-menu-list');
        const floatingBtn = document.getElementById('floating-sources-btn');
        
        if (this.lastScrapedStreams.length > 0) {
            if (vipMenuList) {
                const isAdmin = localStorage.getItem('selva_admin_auth') === 'true';
                const movieRef = this.currentPlayerMovie || {};
                const favHashes = movieRef.suggestedVipHashes || (movieRef.suggestedVipHash ? [movieRef.suggestedVipHash] : []);
                
                const filteredStreams = this.lastScrapedStreams.filter(s => {
                    // Excluir Debrid porque ya no se usa
                    const isDebrid = (s.name || '').toLowerCase().includes('[rd+]') || 
                                     (s.name || '').toLowerCase().includes('debrid') || 
                                     (s.title || '').toLowerCase().includes('[rd+]') ||
                                     (s.providerName || '').toLowerCase().includes('debrid');
                    if (isDebrid) return false;

                    const isSuggested = favHashes.includes(s.infoHash) || favHashes.includes(s.url);
                    const isPublicLink = movieRef.embed && (movieRef.embed === s.url || movieRef.embed === s.infoHash);
                    
                    if (isAdmin) return true; // Admin ve todo lo no-debrid
                    return isSuggested || isPublicLink || s.isPublic; 
                });

                // 🔥 FUENTE OFICIAL (BASE DE DATOS):
                if (movieRef.embed) {
                    const cleanEmbed = this.limpiarEmbed(movieRef.embed);

                    if (!filteredStreams.find(s => s.url === cleanEmbed || s.infoHash === cleanEmbed)) {
                        filteredStreams.unshift({
                            title: "[SERVIDOR OFICIAL] Reproductor Selva",
                            name: "🌐 Servidor Directo",
                            url: cleanEmbed,
                            infoHash: cleanEmbed,
                            isPublic: true
                        });
                    }

                    const manualInput = document.getElementById('admin-manual-link-input');
                    if (manualInput && isAdmin) {
                        manualInput.value = cleanEmbed;
                    }
                }

                if (floatingBtn) {
                    floatingBtn.innerHTML = `✅ ${filteredStreams.length} FUENTES VIP ▾`;
                }

                if (filteredStreams.length === 0 && !isAdmin) {
                    vipMenuList.innerHTML = '<div style="padding:20px; text-align:center; opacity:0.6; font-size:13px; font-family:\'Sora\',sans-serif;">⏳ Buscando fuentes en español... Vuelve en un momento.</div>';
                    return;
                }

                vipMenuList.innerHTML = filteredStreams.map((s, index) => {
                    const realIndex = this.lastScrapedStreams.indexOf(s);
                    const qRaw = ((s.title || '') + ' ' + (s.name || '')).toLowerCase();
                    
                    // 📊 DETECCIÓN DE CALIDAD
                    const quality = qRaw.includes('4k') || qRaw.includes('uhd') ? '4K UHD' : (qRaw.includes('1080') ? '1080p FHD' : (qRaw.includes('720') ? '720p HD' : 'HD'));
                    
                    // 🌍 IDIOMAS Y BANDERAS
                    const isLatino = qRaw.includes('latino') || qRaw.includes('latin') || qRaw.includes('cinecalidad') || qRaw.includes('dual');
                    const isCastellano = qRaw.includes('castellano') || qRaw.includes('espana') || qRaw.includes('españa') || qRaw.includes('spanish');
                    const isEnglish = qRaw.includes('english') || qRaw.includes('subbed') || qRaw.includes('subtitulado') || qRaw.includes('subs');
                    
                    let langLabel = 'MULTI';
                    // s.lang viene declarado en las fuentes públicas: no adivinamos por texto
                    if (s.lang === 'latino') langLabel = '🇲🇽 LATINO';
                    else if (s.lang === 'subs') langLabel = '💬 SUBS · audio original';
                    else if (s.lang === 'propio') langLabel = '🔗 ENLACE PROPIO';
                    else if (isLatino) langLabel = '🇲🇽 LATINO';
                    else if (isCastellano) langLabel = '🇪🇸 CASTELLANO';
                    else if (isEnglish) langLabel = '🇺🇸 INGLÉS';

                    // 📦 FORMATO Y PESO
                    const formatMatch = qRaw.match(/\.(mkv|mp4|m3u8|avi|ts)/i);
                    const fileFormat = s.detectedFormat || (formatMatch ? formatMatch[1].toUpperCase() : 'VIDEO');
                    
                    const weightMatch = qRaw.match(/(\d+(\.\d+)?\s*(gb|mb))/i);
                    const weight = s.detectedWeight || (weightMatch ? weightMatch[0].toUpperCase() : '');

                    // ⚙️ MODO ADMIN: Botones para coronar o exportar
                    const isSuggested = favHashes.includes(s.infoHash) || favHashes.includes(s.url);
                    const isPlaying = this.currentPlayingHash && (s.infoHash === this.currentPlayingHash || s.url === this.currentPlayingHash);
                    const isPublicLink = movieRef.embed && (movieRef.embed === s.url || movieRef.embed === s.infoHash);

                    // ⚙️ Los botones de exportación y administración ahora están 100% en el Admin Panel Modal
                    const crownBtn = '';


                    // Etiqueta de estado: una sola, en línea (antes eran banners
                    // diagonales rotados que se encimaban con el resto y ensuciaban).
                    let tagHtml = '';
                    if (isSuggested) tagHtml = `<span class="vip-tag vip-tag-crown">👑 ${isAdmin ? 'SUGERIDA' : 'PREMIUM'}</span>`;
                    else if (isPublicLink) tagHtml = `<span class="vip-tag vip-tag-official">🌐 OFICIAL</span>`;
                    // Antes era "el que quede primero en la lista" (index === 0), pero
                    // eso etiquetaba a cualquiera que llegara primero, no siempre al
                    // mejor. Vimeus se comporta mejor y con menos publicidad que el
                    // resto, así que la etiqueta va atada a ella, no a la posición.
                    else if (s.providerName === 'Vimeus') tagHtml = `<span class="vip-tag vip-tag-best">Recomendado</span>`;
                    // El resto (FlixLatam, RepelisHD, DiPelis) son sitios de
                    // terceros con su propia publicidad/popups — se avisa para
                    // que no sorprenda si aparece algo raro al tocarlas.
                    else tagHtml = `<span class="vip-tag vip-tag-external" title="Sitio externo">🔗 EXTERNO</span>`;

                    const accent = isSuggested ? '#FF6600' : (isPublicLink ? '#00f2ff' : '#2ECC71');

                    return `
                        <div class="stream-card-vip${isPlaying ? ' is-playing' : ''}" style="--vip-accent:${accent};" tabindex="0" role="button" data-tvnav
                             onclick='if(event.target.closest("button")) return; SelvaStream.toggleVipMenu(); SelvaStream.elegirFuenteManual(${realIndex === -1 ? JSON.stringify(s).replace(/'/g, "&apos;") : `SelvaStream.lastScrapedStreams[${realIndex}]`})'>
                            <div class="vip-card-head">
                                <span class="vip-provider">${s.providerName || 'SERVIDOR'}</span>
                                ${s.providerName === 'Vimeus' ? tagHtml : (isPlaying ? `<span class="vip-tag vip-tag-playing">● VIENDO</span>` : tagHtml)}
                            </div>
                            <div class="vip-lang">${langLabel}</div>
                            <div class="vip-meta">
                                <span class="vip-chip">${quality}</span>
                                <span class="vip-chip vip-chip-green">${fileFormat}</span>
                                ${s.detectedVideoCodec ? `<span class="vip-chip">${s.detectedVideoCodec}</span>` : ''}
                                ${s.detectedAudioCodec ? `<span class="vip-chip vip-chip-blue">🎵 ${s.detectedAudioCodec}</span>` : ''}
                                ${weight ? `<span class="vip-chip-plain">⚖️ ${weight}</span>` : ''}
                            </div>
                            ${crownBtn}
                        </div>
                    `;
                }).join('');
                requestAnimationFrame(() => this.syncFranja());
            }
        } else {
            if (vipMenuList) {
                vipMenuList.innerHTML = '<p style="text-align:center; opacity:0.5; font-size:12px; margin-top:20px; font-family:\'Sora\',sans-serif;">Buscando fuentes disponibles en la selva...</p>';
            }
        }
    },

    renderControls() {
        const root = document.getElementById('player-controls-root');
        if (!root) return;
        
        const isSeries = ['series', 'tv', 'anime'].includes(this.currentPlayerMovie?.type);
        const hasSelectors = !!document.getElementById('selva-season');

        if (isSeries && !hasSelectors) {
            root.innerHTML = `
                <div class="series-selectors selva-epbar">
                    <button id="selva-ep-prev" class="selva-epbar-btn" data-tvnav title="Episodio anterior" aria-label="Episodio anterior"
                            onclick="SelvaStream.siguienteEpisodio(-1)">&#8249;</button>
                    <button id="selva-ep-open" class="selva-epbar-main" data-tvnav title="Elegir episodio" aria-label="Elegir episodio"
                            onclick="SelvaStream.abrirPanelEpisodios()">
                        <span class="material-symbols-outlined">format_list_bulleted</span>
                        <span id="selva-ep-label">T1 · E1</span>
                    </button>
                    <button id="selva-ep-next" class="selva-epbar-btn" data-tvnav title="Siguiente episodio" aria-label="Siguiente episodio"
                            onclick="SelvaStream.siguienteEpisodio(1)">&#8250;</button>
                    <select id="selva-season" hidden></select>
                    <select id="selva-episode" hidden></select>
                </div>
            `;
        } else if (!isSeries) {
            root.innerHTML = '';
        }

        // Siempre actualizar la lista VIP independientemente de los selectores generales
        this.renderVipMenuList();
    },

    close() {
        this.cerrarPanelEpisodios();
        clearTimeout(this._epTimer);
        this.setRobotsShield(false);
        const modal = document.getElementById('player-modal');
        const iframe = document.getElementById('player-iframe');
        const nativePlayer = document.getElementById('native-video-player');

        // Sin esto el vigilante seguía corriendo y hacía saltar de servidor
        // con el reproductor ya cerrado.
        clearTimeout(this._vigilante);
        this.streamActual = null;

        if (modal) modal.style.display = 'none';
        if (iframe) {
            iframe.removeAttribute('src');
            window.setIframeSource('player-iframe', 'about:blank');
        }

        if (nativePlayer) {
            nativePlayer.pause();
            nativePlayer.removeAttribute('src');
            nativePlayer.load();
        }

        const dynamicSources = document.getElementById('vip-dynamic-container');
        if (dynamicSources) dynamicSources.style.display = 'none';

        if (this.hls) {
            this.hls.destroy();
            this.hls = null;
        }

        document.body.style.overflow = ''; // Restaurar scroll

        // Devolver el modal al body para que la próxima apertura parta de cero
        this.desacoplar();
        // Si el player se cerró estando en una ficha (falla, cierre por otra
        // vía), la ficha sin video no se queda: el vigilante la saca.
        if (window.location.hash.startsWith('#detail/')) window._vigilarFichaSinPlayer?.(0, 700);

        // 🧹 Limpieza de controles
        const root = document.getElementById('player-controls-root');
        if (root) root.innerHTML = '';
    },

    // ─── Acople del reproductor (escritorio) ─────────────────────────
    estaAcoplado() {
        return document.getElementById('player-modal')?.classList.contains('player-acoplado') || false;
    },

    // Mete el modal dentro de la ficha para que conviva con la información.
    // Solo en escritorio y solo si el detalle está visible.
    acoplar() {
        const modal = document.getElementById('player-modal');
        const muelle = document.getElementById('detail-player-dock');
        const detalle = document.getElementById('detail-view');
        if (!modal || !muelle) return;

        // En móvil también se acopla (arriba, en 16:9, con la info debajo);
        // lo que cambia es la maquetación, que la resuelve el CSS.
        const enFicha = detalle && detalle.style.display !== 'none';
        if (!enFicha) return;

        if (modal.parentElement !== muelle) muelle.appendChild(modal);
        modal.classList.add('player-acoplado');

        // Aunque el hero encoge, si la página venía scrolleada el player puede
        // quedar fuera de vista. Lo traemos para que se vea al instante.
        requestAnimationFrame(() => {
            muelle.scrollIntoView({ block: 'center', behavior: 'smooth' });
        });
    },

    // Devuelve el modal al <body>. Solo al cerrar: mover el elemento reinicia el
    // iframe, así que durante la reproducción no se toca el DOM.
    desacoplar() {
        const modal = document.getElementById('player-modal');
        if (!modal) return;
        modal.classList.remove('player-acoplado', 'player-expandido');
        if (modal.parentElement !== document.body) document.body.appendChild(modal);
    },

    // Agranda y encoge el player SIN tocar el DOM: mover el elemento reiniciaría
    // el iframe y el vídeo volvería a empezar. Aquí solo cambia una clase, así
    // que la reproducción continúa donde iba.
    // Aviso "doble toque = pantalla completa". SOLO en celular: ahí la pantalla
    // completa se hace con doble toque. En escritorio está el botón ⛶, así que
    // no se muestra ningún aviso.
    mostrarAvisoPantalla() {
        const hint = document.getElementById('fullscreen-hint');
        if (!hint) return;
        if (window.innerWidth > 1023) { hint.style.display = 'none'; return; }
        hint.textContent = '👆 Doble toque para pantalla completa';
        hint.style.display = 'block';
        hint.style.opacity = '1';
        clearTimeout(this._hintTimer);
        this._hintTimer = setTimeout(() => {
            hint.style.opacity = '0';
            setTimeout(() => { hint.style.display = 'none'; }, 600);
        }, 4000);
    },

    alternarPantalla() {
        const modal = document.getElementById('player-modal');
        if (!modal) return;

        if (!modal.classList.contains('player-acoplado')) return;

        const expandido = modal.classList.toggle('player-expandido');
        document.body.style.overflow = expandido ? 'hidden' : '';

        // El muelle es sticky con z-index propio, y eso crea un contexto de
        // apilamiento que encierra al player: por alto que sea su z-index nunca
        // superaría a la barra superior. Al expandir lo volvemos estático para
        // que el player compita en el nivel de la página.
        document.getElementById('detail-player-dock')
            ?.classList.toggle('dock-expandido', expandido);

        const btn = document.getElementById('player-expand-btn');
        if (btn) {
            btn.textContent = expandido ? '⤡' : '⛶';
            btn.title = expandido ? 'Volver junto a la ficha' : 'Pantalla completa';
        }

        // Nota: este botón solo existe en escritorio (en celular se oculta por
        // CSS). Aquí solo se agranda/encoge la caja del player con una clase,
        // MISMO mecanismo que ya funcionaba: no se pide requestFullscreen ni se
        // toca el iframe, así la reproducción sigue donde iba y no se dispara
        // la pantalla que provoca los popups. En celular la pantalla completa
        // limpia va por doble toque (reproductor nativo del teléfono).
    },

    // El campo `embed` a veces se guarda como URL y a veces como <iframe ...> pegado
    // entero desde el panel. Normalizarlo en un solo sitio evita que el mismo servidor
    // aparezca dos veces en el menú (el crudo y el limpio no se reconocían iguales).
    limpiarEmbed(embed) {
        if (!embed) return '';
        let url = embed;
        if (url.includes('<iframe')) {
            const m = url.match(/src="([^"]+)"/);
            if (m) url = m[1];
        }
        if (url.includes('streamtape.com/v/')) url = url.replace('/v/', '/e/');
        if (url.includes('earnvids.com/watch/')) url = url.replace('/watch/', '/e/');
        if (url.includes('earnvids.com/d/')) url = url.replace('/d/', '/e/');
        if (url.includes('earnvids.com/embed-')) url = url.replace('/embed-', '/e/');
        return url.trim();
    },

    // Link manual cargado desde el editor de episodios del admin para un
    // capítulo puntual (movie.episodes = { "1-1": "https://...", "1-2": ... },
    // clave "{temporada}-{episodio}"). null si no hay nada cargado para ese
    // capítulo, para que el llamador siga con el flujo normal (embed / públicas).
    getEpisodeOverride(movie, season, episode) {
        if (!movie || !movie.episodes) return null;
        const url = movie.episodes[`${season}-${episode}`];
        return (url && url.trim()) ? url.trim() : null;
    },

    // 🌐 Catálogo único de fuentes públicas.
    // lang: 'latino' = doblaje español latino | 'subs' = audio original (inglés) + subtítulos
    buildPublicStreams(queryType) {
        const movie = this.currentPlayerMovie || {};
        const tmdbId = movie.tmdbId;
        const imdbId = movie.imdbId;
        if (!tmdbId && !imdbId) return [];

        const tid = tmdbId || imdbId;
        const isTv = queryType === 'series';
        const s = isTv ? (document.getElementById('selva-season')?.value || 1) : null;
        const e = isTv ? (document.getElementById('selva-episode')?.value || 1) : null;
        const movieTitle = movie.title || "Película";
        const epTag = isTv ? ` T${s}E${e}` : '';

        // Helper para normalizar slugs al formato de PelisPlus
        const cleanSlug = (text) => {
            if (!text) return "";
            return text.toString().toLowerCase()
                .normalize("NFD")
                .replace(/[\u0300-\u036f]/g, "") // Eliminar acentos
                .replace(/[^a-z0-9\s-]/g, "") // Eliminar caracteres especiales
                .trim()
                .replace(/\s+/g, "-") // Espacios a guiones
                .replace(/-+/g, "-") // Colapsar guiones múltiples
                .replace(/^-+|-+$/g, ""); // Sin esto, un guion (o espacio) al
                // final del título (ej. "Los Vigilantes -") sobrevivía a todo
                // el resto y el slug quedaba "los-vigilantes-": otra URL
                // distinta para DiPelis/PelisPlus, que manda a su portada.
        };
        const slug = cleanSlug(movieTitle);

        const defs = [];

        // 🎬 Vimeus (el servidor real; LaMovie es solo un sitio que lo usa):
        // igual que los demás, tiene huecos de catálogo — un título que no
        // tiene devuelve una página real de "Not Found" (200, no vacía ni
        // colgada), así que el vigilante por timeout NO lo detecta. Como acá
        // es la prioridad #1 y arranca sola, un hueco se veía como pantalla
        // negra directo. A diferencia de DiPelis, Vimeus SÍ tiene CORS
        // habilitado, así que se puede chequear el contenido directo desde
        // el navegador (sin worker) antes de ofrecerla.
        if (tid) {
            const tipoVimeus = movie.type === 'anime' ? 'anime' : (isTv ? 'serie' : 'movie');
            const epParams = isTv ? `&se=${s}&ep=${e}` : '';
            const buildVimeusUrl = (idParam, conEp) => `https://vimeus.net/e/${tipoVimeus}?${idParam}${conEp ? epParams : ''}&view_key=${this.VIMEUS_VIEW_KEY}`;

            // Lista de candidatos a probar en orden, sin repetir URLs. Dos
            // problemas reales encontrados en catalogo:
            // 1. Vimeus indexa mas confiable por TMDB que por IMDB (su propia
            //    API de catalogo, sincronizarCatalogoVimeus, solo entrega
            //    tmdb_id) — un titulo con IMDB valido dio 404 real por imdb=
            //    y 200 por tmdb= (Avatar: Aang, El ultimo Maestro Aire).
            // 2. Para series, algunos "especiales" de un solo capitulo estan
            //    indexados sin selector de episodio: con &se=&ep= dan 404,
            //    sin esos params dan 200 (Contigo Capitan).
            // Se prueba TMDB antes que IMDB, y con episodio antes que sin,
            // pero se agotan las 4 combinaciones antes de rendirse.
            const idCandidatos = [];
            if (tmdbId) idCandidatos.push(`tmdb=${tmdbId}`);
            if (imdbId) idCandidatos.push(`imdb=${imdbId}`);

            const urls = [];
            const vistas = new Set();
            const agregar = (idParam, conEp) => {
                const url = buildVimeusUrl(idParam, conEp);
                if (!vistas.has(url)) { vistas.add(url); urls.push(url); }
            };
            idCandidatos.forEach(idParam => agregar(idParam, true));
            // Solo probar sin &se=&ep= en T1E1 (especiales de 1 capítulo). Si el usuario
            // pidió T2E1 o E3 y Vimeus no lo tiene, caer a la URL sin episodio cargaba
            // el menú lateral completo de Vimeus (T1E1) cortado dentro del reproductor.
            if (isTv && Number(s) === 1 && Number(e) === 1) {
                idCandidatos.forEach(idParam => agregar(idParam, false));
            }

            this.fetchVimeusSource(urls, movieTitle);
        }

        // 🇲🇽 DiPelis se inserta después de Vimeus por código (ver
        // fetchDiPelisSource), así que el orden real termina siendo
        // Vimeus → DiPelis → RepelisHD → PelisMart → FlixLatam, como se pidió.
        if (slug && !isTv) {
            this.fetchDiPelisSource(slug, movieTitle);
        }

        // 🎬 RepelisHD: no resuelve el video en su propia página, pero su
        // botón "reproducir" carga un iframe de verhdlink.cam con el IMDb ID
        // directo en la URL — igual de simple que FlixLatam, no hace falta
        // scraping. Solo películas: no encontré el patrón de series.
        if (imdbId && !isTv) {
            defs.push({ lang: 'latino', name: "🎬 REPELISHD", providerName: "RepelisHD",
                url: `https://verhdlink.cam/movie/${imdbId}` });
        }

        // 🍿 PelisMart: mismo backend que FlixLatam (mismo patrón /vidurl/ por
        // IMDb y el iframe que devuelve corre sobre el mismo EMBED69) — es un
        // dominio espejo, no un proveedor distinto. Va justo antes de FlixLatam
        // porque a veces un ISP bloquea uno de los dos dominios y no el otro
        // (ver Red bloquea dominios de streaming), así que sirve de respaldo
        // real aunque el contenido detrás sea idéntico.
        if (imdbId) {
            defs.push({ lang: 'latino', name: "🍿 PELISMART · EMBED69", providerName: "PelisMart",
                url: isTv
                    ? `https://pelismart.mov/vidurl/${imdbId}-${s}x${e < 10 ? '0' + e : e}/`
                    : `https://pelismart.mov/vidurl/${imdbId}/` });
        }

        // 🇲🇽 FlixLatam es un resolver por IMDb: la página que devuelve corre sobre
        // EMBED69 y trae selector Latino / Castellano / Subtitulado. Al final de
        // la lista sincrónica: se reportó fallando seguido con datos móviles
        // (ver siguienteFuente, avisa "probá con wifi" cuando esta falla).
        if (imdbId) {
            defs.push({ lang: 'latino', name: "🇲🇽 FLIXLATAM · EMBED69", providerName: "FlixLatam",
                url: isTv
                    ? `https://flixlatam.com/vidurl/${imdbId}-${s}x${e < 10 ? '0' + e : e}/`
                    : `https://flixlatam.com/vidurl/${imdbId}/` });
        }

        // 🇲🇽 PelisPlus: RETIRADO 2026-07-27 a pedido — reportado repetidas
        // veces sin cargar. Era el único de los 5 con series Y latino aparte
        // de Vimeus, pero Vimeus ya cubre ese mismo rol.

        // 💬 Audio original + subtítulos: RETIRADOS del todo 2026-07-27 a
        // pedido (VidsrcMe incluido) — ninguno traía doblaje latino
        // garantizado, y eso es justo lo que no se quiere. Ojo: sin esto, una
        // serie sin imdbId (o donde FlixLatam Y PelisPlus fallen) se queda
        // sin ninguna fuente — es el trade-off que se pidió, no un olvido.
        //
        // Retirados antes (2026-07-22) por no servir video en absoluto:
        //   moviesapi.club → NXDOMAIN en varias ISP (incluida la de casa)
        //   vidsrc.xyz     → NXDOMAIN global, dominio muerto
        //   vidsrc.pro     → 301 a embed.su, era un duplicado
        //   embed.su       → falla TCP/TLS
        //   vidsrc.cc      → falla TCP/TLS
        //   vidsrc.to      → 200 pero solo devuelve un cascarón de anuncios (llvpn.com)
        //   vidsrc.me, multiembed.mov (SuperEmbed), vidlink.pro → funcionaban,
        //     pero solo en inglés con subtítulos, nunca doblaje latino

        return defs.map((d, i) => ({
            ...d,
            title: `[${d.lang === 'latino' ? 'ESPAÑOL LATINO' : 'SUBTITULADO'}] 🌐 ${movieTitle}${epTag} - Servidor ${i + 1}`,
            isPublic: true
        }));
    },

    // Vimeus tiene CORS abierto, así que a diferencia de DiPelis esto no
    // necesita worker: se chequea el HTML directo desde el navegador. Un
    // título que Vimeus no tiene devuelve 200 con una página real de
    // "Not Found" (no vacía, no cuelga), así que sin este chequeo el
    // vigilante por timeout jamás lo detectaría — y como Vimeus es la
    // prioridad #1 y arranca sola, eso era pantalla negra directa.
    async fetchVimeusSource(urls, movieTitle) {
        const candidatos = Array.isArray(urls) ? urls : [urls]; // por compatibilidad si algo llama con un solo string
        const tituloAlPedir = this.currentPlayerMovie;

        for (const url of candidatos) {
            try {
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), 8000);
                const res = await fetch(url, { signal: controller.signal });
                clearTimeout(timeoutId);
                const html = await res.text();
                // Este candidato (combinación de ID/episodio) no dio con el
                // título — se prueba el siguiente antes de rendirse.
                if (!res.ok || /not found/i.test(html)) continue;

                // "Vimeus Fantasma": responde 200 (no es un "not found" real)
                // pero matchea contra un título sin contenido cargado del otro
                // lado (temporadas/embeds vacíos) — mismo chequeo que ya usa
                // la auditoría del admin (vimeusEstadoTitulo). Sin esto,
                // Vimeus se quedaba con la prioridad #1 y nunca dejaba pasar
                // a DiPelis/RepelisHD/FlixLatam aunque no fuera a reproducir nada.
                const dataMatch = html.match(/<script type="text\/json" id="data">([\s\S]*?)<\/script>/);
                if (dataMatch) {
                    try {
                        const data = JSON.parse(dataMatch[1]);
                        const sinContenido = !data.title
                            || (Array.isArray(data.seasons) && data.seasons.length === 0)
                            || (Array.isArray(data.embeds) && data.embeds.length === 0);
                        if (sinContenido) continue;
                    } catch (e) { /* si no se puede parsear, se sigue como antes (con contenido) */ }
                }

                if (this.currentPlayerMovie !== tituloAlPedir) return;
                if ((this.lastScrapedStreams || []).some(s => s.providerName === 'Vimeus')) return;

                const nuevaFuente = {
                    lang: 'latino',
                    name: "🎬 VIMEUS",
                    providerName: "Vimeus",
                    url,
                    title: `[ESPAÑOL LATINO] 🌐 ${movieTitle} - VIMEUS`,
                    isPublic: true
                };

                // Primera de la lista a pedido, y toma el control de la
                // reproducción (auto-upgrade) — pero solo si el usuario no
                // eligió nada a mano mientras se confirmaba (~lo que tarde el
                // fetch, normalmente rápido al tener CORS y no pasar por worker).
                // REVERTIDO: se probó frenar este auto-upgrade una vez que la
                // fuente rápida ya hubiera cargado, pero eso hacía que Vimeus
                // (la mejor fuente) nunca tomara el control si RepelisHD/etc.
                // arrancaban primero — se veía Vimeus listado como "Mejor
                // Calidad" pero nunca se reproducía. El bug real (Vimeus
                // marcado como bloqueado en pleno anuncio) va por otro lado.
                if (this._oficialManda) {
                    // Hay enlace propio del admin: Vimeus entra como alternativa
                    // (segunda de la lista, detrás del "Servidor Oficial") y NO
                    // se pisa la reproducción. Si el oficial muere, siguienteFuente
                    // salta a Vimeus solo.
                    const lista = [...(this.lastScrapedStreams || [])];
                    lista.splice(1, 0, nuevaFuente);
                    this.lastScrapedStreams = lista;
                } else {
                    this.lastScrapedStreams = [nuevaFuente, ...(this.lastScrapedStreams || [])];
                    if (!this._fuenteElegidaAMano) {
                        this.handleExternalStream(nuevaFuente);
                    }
                }
                this.renderControls();
                return;
            } catch (e) {
                console.warn('Vimeus no respondió para un candidato, probando el siguiente:', url, e);
            }
        }
    },

    // Pide al worker el link real de DiPelis y lo suma a la lista de fuentes
    // ya mostrada, sin bloquear el arranque (tarda ~3s: ver buildPublicStreams).
    // "Disparar y olvidar" — si tarda más de 8s o falla, no pasa nada, el
    // usuario ya está viendo otra fuente.
    async fetchDiPelisSource(slug, movieTitle) {
        const tituloAlPedir = this.currentPlayerMovie;
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 8000);
            const res = await fetch(`${this.MASTER_WORKER_URL}/flix/dipelis?slug=${encodeURIComponent(slug)}`, {
                headers: { 'x-selva-auth': this.AUTH_TOKEN },
                signal: controller.signal
            });
            clearTimeout(timeoutId);
            const data = await res.json();
            if (!data.url) return;

            // Si en el medio tiempo se cerró el player o se cambió de título,
            // no mezclamos la fuente de una película con la de otra.
            if (this.currentPlayerMovie !== tituloAlPedir) return;
            if ((this.lastScrapedStreams || []).some(s => s.providerName === 'DiPelis')) return;

            const nuevaFuente = {
                lang: 'latino',
                name: "🇲🇽 DIPELIS",
                providerName: "DiPelis",
                url: data.url,
                title: `[ESPAÑOL LATINO] 🌐 ${movieTitle} - DIPELIS`,
                isPublic: true
            };

            // A pedido, DiPelis vuelve a prioridad #2 (Vimeus > DiPelis >
            // RepelisHD > FlixLatam) — en la lista Y en quién reproduce, no
            // solo el orden visual. Se inserta justo después de Vimeus (antes
            // de RepelisHD), y hace auto-upgrade como Vimeus: si esta ya tomó
            // el control no se lo pisa, pero si no (todavía no respondió, o
            // no tiene el título), DiPelis reemplaza a lo que haya arrancado
            // instantáneo (RepelisHD/FlixLatam).
            const lista = [...(this.lastScrapedStreams || [])];
            if (this._oficialManda) {
                // Con enlace propio del admin, DiPelis va detrás del oficial
                // (y de Vimeus si ya entró) como alternativa, sin pisar la
                // reproducción.
                const idxVimeus = lista.findIndex(s => s.providerName === 'Vimeus');
                lista.splice(idxVimeus === -1 ? 1 : idxVimeus + 1, 0, nuevaFuente);
                this.lastScrapedStreams = lista;
            } else {
                const idxVimeus = lista.findIndex(s => s.providerName === 'Vimeus');
                lista.splice(idxVimeus === -1 ? 0 : idxVimeus + 1, 0, nuevaFuente);
                this.lastScrapedStreams = lista;

                if (!this._fuenteElegidaAMano && this.streamActual?.providerName !== 'Vimeus') {
                    this.handleExternalStream(nuevaFuente);
                }
            }

            this.renderControls();
        } catch (e) {
            console.warn('DiPelis (worker) no respondió:', e);
        }
    },

    async loadDebridAuto(id, type) {
        this.lastScrapedStreams = [];
        this.renderVipMenuList();

        const startScreen = document.getElementById('player-start-screen');
        const iframe = document.getElementById('player-iframe');
        const loader = document.getElementById('player-loader');
        const nativeContainer = document.getElementById('native-player-container');
        const nativePlayer = document.getElementById('native-video-player');

        if (startScreen) startScreen.style.display = 'none';
        if (iframe) iframe.style.display = 'none';
        if (loader) {
            loader.style.display = 'flex';
            loader.style.opacity = '1';
        }
        if (nativeContainer) nativeContainer.style.display = 'none';
        if (nativePlayer) nativePlayer.pause();

        const movie = this.currentPlayerMovie;
        let queryId = id || movie?.imdbId || movie?.tmdbId;
        const queryType = type || (['series', 'tv', 'anime'].includes(movie?.type) ? 'series' : 'movie');

        let season = 1;
        let episode = 1;
        if (queryType === 'series') {
            const sEl = document.getElementById('selva-season');
            const eEl = document.getElementById('selva-episode');
            if (sEl) season = parseInt(sEl.value) || 1;
            if (eEl) episode = parseInt(eEl.value) || 1;
            
            this.currentEpisodeId = `s${season}e${episode}`;
            this.currentEpisodeLabel = `T${season} E${episode}`;
            queryId = `${queryId}:${season}:${episode}`;

            // Guardamos qué capítulo se está viendo AHORA (no el tiempo exacto,
            // eso solo se puede con video nativo) para que la próxima vez que
            // se abra esta serie, el selector arranque en este mismo capítulo.
            this._marcarVisto(movie, season, episode);
            if (typeof window.markWatchingEpisode === 'function') {
                window.markWatchingEpisode(movie, season, episode, this.currentEpisodeLabel);
            }
        } else {
            this.currentEpisodeId = null;
            this.currentEpisodeLabel = null;
        }

        // 1. Cargar las fuentes públicas disponibles (MoviesAPI Latino, Embed.su, etc.)
        const publicStreams = this.buildPublicStreams(queryType);

        // PRIORIDAD 0: Link Manual por Episodio (T{season}E{episode} puntual,
        // cargado desde el editor de episodios del admin) — le gana al embed
        // genérico de PRIORIDAD 1, que para series es el mismo link repetido
        // en todos los capítulos.
        if (queryType === 'series') {
            const episodeOverride = this.getEpisodeOverride(movie, season, episode);
            if (episodeOverride) {
                this._oficialManda = true;
                const cleanEmbed = this.limpiarEmbed(episodeOverride);
                this.lastScrapedStreams = [{
                    url: cleanEmbed,
                    name: '🌐 SERVIDOR OFICIAL',
                    title: movie.title || 'Servidor Oficial',
                    providerName: 'Admin',
                    isPublic: true
                }, ...publicStreams];

                this.handleExternalStream(this.lastScrapedStreams[0]);
                this.renderControls();
                return;
            }
        }

        // PRIORIDAD 1: Link Manual de Administrador (Vía Panel Admin)
        if (movie && movie.embed && (movie.embed.startsWith('http') || movie.embed.includes('<iframe'))) {
            this._oficialManda = true;
            const cleanEmbed = this.limpiarEmbed(movie.embed);

            console.log("💎 Usando Link Manual Oficial");
            this.lastScrapedStreams = [{
                url: cleanEmbed,
                name: '🌐 SERVIDOR OFICIAL',
                title: movie.title || 'Servidor Oficial',
                providerName: 'Admin',
                isPublic: true
            }, ...publicStreams];

            this.handleExternalStream(this.lastScrapedStreams[0]);
            this.renderControls();
            return;
        }

        // Los rastreadores de torrents (Torrentio, Comet, Knightcrawler, MediaFusion)
        // se retiraron: el navegador solo puede hablar WebRTC y los torrents públicos
        // tienen peers de BitTorrent normal, así que se quedaban en 0 peers para
        // siempre. Real-Debrid era el puente que los convertía en enlace directo y ya
        // no está contratado. Aportaban ~49 fuentes irreproducibles (varias ni siquiera
        // de la película pedida) y desordenaban las buenas, así que admin y visitante
        // ven ahora exactamente la misma lista.
        //
        // 📌 2026-08-15: se borró también lo que quedaba de ese camino, porque ninguna
        // fuente genera ya `infoHash` y por tanto era inalcanzable: callMasterWorker
        // (puente a Real-Debrid), handleP2PStream, el cliente WebTorrent y su widget
        // de estado. De paso se sacó el <script> de webtorrent.min.js del index.html:
        // eran 0.9 MB que bajaba CADA visitante para código que no podía correr.
        // Si algún día se recontrata Real-Debrid, todo eso está en el historial de
        // git (commit bb0d189). OJO: MASTER_WORKER_URL NO era de Real-Debrid — sigue
        // vivo para /flix/check, /flix/dipelis y /flix/vimeus-catalog.
        if (publicStreams.length > 0) {
            this.lastScrapedStreams = publicStreams;
            // Al cambiar de capítulo respetamos el servidor que el usuario venía viendo
            const elegido = publicStreams.find(s => s.providerName === this.preferredProvider);
            this.handleExternalStream(elegido || publicStreams[0]);
            this.renderControls();
        } else {
            if (loader) loader.style.display = "none";
            if (startScreen) {
                startScreen.style.display = "flex";
                const msgEl = document.getElementById("vip-status-msg");
                if (msgEl) msgEl.innerHTML = '<span style="color:#e74c3c;">⚠️ Contenido no disponible en este momento.</span>';
            }
        }
    },

    playFirstAvailable() {
        if (this.lastScrapedStreams && this.lastScrapedStreams.length > 0) {
            this.handleExternalStream(this.lastScrapedStreams[0]);
        } else {
            console.warn("No hay fuentes listas para reproducir automáticamente.");
            this.fetchExternalStreams();
        }
    },

    // Clic manual del usuario en el menú de fuentes. Se distingue de un
    // cambio automático (arranque inicial, salto por falla, o el auto-upgrade
    // a DiPelis en fetchDiPelisSource) para que, una vez que el usuario elige
    // a mano, nada le pise esa elección por debajo sin que él lo pida.
    elegirFuenteManual(stream) {
        this._fuenteElegidaAMano = true;
        this.handleExternalStream(stream);
    },

    handleExternalStream(stream) {
        console.log("💎 Cargando fuente externa:", stream);
        this.currentPlayingHash = stream.infoHash || stream.url;
        // Guardamos cuál está sonando para saber desde dónde saltar si muere
        this.streamActual = stream;

        // Recordamos el servidor elegido para no perderlo al cambiar de capítulo
        if (stream.isPublic && stream.providerName) {
            this.preferredProvider = stream.providerName;
        }

        const loader = document.getElementById('player-loader');
        const startScreen = document.getElementById('player-start-screen');
        const nativePlayer = document.getElementById('native-video-player');
        const iframe = document.getElementById('player-iframe');

        if (startScreen) startScreen.style.display = 'none';

        // MOTOR DIRECTO / EMBED (URLs)
        if (stream.url) {
            if (loader) loader.style.display = 'none';
            let finalUrl = stream.url;

            // Limpieza de iframes si vienen crudos
            if (finalUrl.includes('<iframe')) {
                const srcMatch = finalUrl.match(/src="([^"]+)"/);
                if (srcMatch) finalUrl = srcMatch[1];
            }

            // Algunos CDNs de canales En Vivo (Perú) no tienen https -- si
            // SelvaMov corre en https (producción), el navegador bloquea esa
            // fuente por "contenido mixto". Se reescribe para que pase por el
            // proxy del worker (/flix/live-proxy), que la reescribe y sirve de
            // vuelta ya en https.
            if (finalUrl.startsWith('http://') && location.protocol === 'https:') {
                finalUrl = `${this.MASTER_WORKER_URL}/flix/live-proxy?url=${encodeURIComponent(finalUrl)}&key=${this.AUTH_TOKEN}`;
            }

            const isHls = finalUrl.includes('.m3u8');
            const isDirectVideo = isHls || finalUrl.endsWith('.mp4') || finalUrl.endsWith('.mkv') || stream.name?.includes('[RD+]') || stream.title?.includes('[RD+]');

            if (isDirectVideo) {
                // Modo Video Nativo
                iframe.style.display = 'none';

                const nativeContainer = document.getElementById('native-player-container');
                if (nativeContainer) nativeContainer.style.display = 'block';
                nativePlayer.style.display = 'block';

                if (isHls && typeof Hls !== 'undefined') {
                    if (this.hls) this.hls.destroy();
                    if (Hls.isSupported()) {
                        this.hls = new Hls();
                        this.hls.loadSource(finalUrl);
                        this.hls.attachMedia(nativePlayer);
                    } else {
                        nativePlayer.src = finalUrl;
                    }
                } else {
                    nativePlayer.src = finalUrl;
                }
                
                nativePlayer.load();
                if (this.currentPlayerMovie.resumeTime > 0) {
                    nativePlayer.currentTime = this.currentPlayerMovie.resumeTime;
                }
                nativePlayer.play().catch(e => console.warn("Auto-play prevented", e));
                this.wireProgressTracking(nativePlayer);
            } else {
                // Modo Iframe
                nativePlayer.style.display = 'none';
                const nativeContainer = document.getElementById('native-player-container');
                if (nativeContainer) nativeContainer.style.display = 'none';

                if (finalUrl.includes('streamtape.com/v/')) {
                    finalUrl = finalUrl.replace('/v/', '/e/');
                }

                iframe.style.display = 'block';
                // setIframeSource clona el iframe, así que el onload que se puso
                // en init() se pierde: el vigilante va sobre el elemento nuevo.
                this.vigilarCarga(window.setIframeSource('player-iframe', finalUrl), stream);
            }
        }
    },

    // --- "Continuar Viendo": solo es posible cuando el video corre en el
    // <video> nativo (HLS/mp4 directo), porque ahí sí controlamos el elemento.
    // Los servidores externos (PelisPlus, VidSrc, etc.) van en iframe de otro
    // origen: el navegador nos bloquea leer su currentTime, así que para esas
    // fuentes no hay forma de guardar progreso.
    wireProgressTracking(video) {
        if (video._selvaProgressWired) return; // un solo listener para toda la vida del <video>
        video._selvaProgressWired = true;

        const guardar = () => {
            if (!video.duration || isNaN(video.duration) || video.currentTime < 1) return;
            if (typeof window.syncPlaybackProgress !== 'function' || !this.currentPlayerMovie) return;
            window.syncPlaybackProgress(this.currentPlayerMovie, video.currentTime, video.duration, this.currentEpisodeId, this.currentEpisodeLabel);
        };

        let lastSync = 0;
        video.addEventListener('timeupdate', () => {
            const now = Date.now();
            if (now - lastSync < 15000) return; // cada 15s, no en cada frame
            lastSync = now;
            guardar();
        });

        // Al pausar o cerrar la pestaña, guardamos la posición exacta aunque
        // no hayan pasado los 15s del intervalo de arriba.
        video.addEventListener('pause', guardar);
        window.addEventListener('beforeunload', guardar);
    },

    injectInPlayerBanner() {
        if (typeof window.getInPlayerAd !== 'function') return;
        const ad = window.getInPlayerAd();
        if (!ad) return;

        this.inPlayerAdShown = true;
        const container = document.getElementById('native-player-container');
        if (!container) return;

        const banner = document.createElement('div');
        banner.id = 'selva-inplayer-ad';
        banner.style.cssText = `
            position: absolute; bottom: 80px; left: 50%; transform: translateX(-50%);
            width: 90%; max-width: 450px; background: rgba(10,10,10,0.95);
            backdrop-filter: blur(15px); border: 1px solid rgba(255,255,255,0.1);
            border-radius: 12px; padding: 12px; display: flex; align-items: center;
            gap: 12px; z-index: 1000; animation: bannerSlideIn 0.5s cubic-bezier(0.175, 0.885, 0.32, 1.275);
            box-shadow: 0 10px 30px rgba(0,0,0,0.5); border-left: 4px solid var(--primary);
        `;

        banner.innerHTML = `
            <style>
                @keyframes bannerSlideIn { from { transform: translate(-50%, 50px); opacity: 0; } to { transform: translate(-50%, 0); opacity: 1; } }
            </style>
            ${ad.media ? `<img src="${ad.media}" style="width: 50px; height: 50px; object-fit: cover; border-radius: 6px;">` : ''}
            <div style="flex: 1; text-align: left;">
                <p style="color: var(--primary); font-size: 0.6rem; font-weight: 900; text-transform: uppercase; margin: 0; letter-spacing: 1px;">Auncio de Apoyo 🌴</p>
                <p style="color: white; font-size: 0.75rem; font-weight: 600; margin: 2px 0;">${ad.message || "Apóyanos para seguir gratis"}</p>
            </div>
            <div style="display: flex; flex-direction: column; gap: 5px;">
                <button id="close-inplayer-ad" style="background: none; border: none; color: #666; font-size: 1.2rem; cursor: pointer; line-height: 1;">&times;</button>
                ${ad.link ? `<a href="${ad.link}" target="_blank" style="background: var(--primary); color: black; font-size: 0.6rem; font-weight: 900; padding: 5px 10px; border-radius: 4px; text-decoration: none; text-align: center;">ABRIR</a>` : ''}
            </div>
        `;

        container.appendChild(banner);

        document.getElementById('close-inplayer-ad').onclick = (e) => {
            e.stopPropagation();
            banner.style.opacity = '0';
            banner.style.transform = 'translate(-50%, 20px)';
            setTimeout(() => banner.remove(), 400);
        };
        
        // Auto-click link handling if desired
        if (ad.link) {
            banner.style.cursor = 'pointer';
            banner.onclick = () => window.open(ad.link, '_blank');
        }
    },
};

window.SelvaStream = SelvaStream;
