# Browser graphics runtime

Flow uses the browser's native rendering APIs, not its own 3D engine. Standalone HTML, fenced HTML in Markdown, and the full-page HTML player retain opaque-origin isolation. WebGL/WebGL2, WebGPU, Canvas2D, WebAssembly, OffscreenCanvas, audio and media run only where the browser provides those APIs. No GPU context is forced or patched, no default FPS cap is applied, and FPS sampling is opt-in through the expanded toolkit.

Three.js, Babylon.js, PlayCanvas, WebGL/WebGPU builds of Unity and Godot, and other browser engines may run if their generated HTML and dependencies are compatible with the sandbox. Serve external assets and modules over HTTPS with appropriate CORS. Blob/data asset fetches and blob workers are permitted. Pointer lock, fullscreen, gamepads and autoplay remain subject to browser permissions and user activation.

HDR requires an HDR-capable browser, display, compositor and authored HDR output (for example, a supported floating-point WebGPU canvas configuration). Flow cannot force HDR and the optional force-light filter changes authored colors; keep it disabled for color-critical content. Threaded WASM / SharedArrayBuffer, service workers and origin-dependent storage are not guaranteed in opaque-origin previews. Do not add allow-same-origin to the editor iframe; a future dedicated isolated hosting origin is required for workloads demanding these capabilities.

Published HTML retains its existing 10 MiB source limit; external assets are separate. This is not a guarantee of game size, performance or engine compatibility. Acceptance on real hardware must cover Chromium, Firefox and Safari; adapter/device creation, context loss, HDR output, keyboard/pointer/gamepad interaction, external textures and WASM, and sustained frame rate on a representative large game.

The existing regression suite checks frame policies and scheduling but does not replace actual browser/GPU tests.


## Native game player and next architecture

The fullscreen player uses native HTML media controls and skips automatic page-color sampling (unless explicit appearance inversion is enabled). The editor preview retains its existing enhancement and scroll bridge. White shell chrome does not imply recoloring the authored game. No engine APIs or GPU formats are overridden. Existing frame-rate controls are opt-in; use Auto for games.

### Isolated bundle runtime (proposed, not implemented)

Do not relax the opaque-origin iframe. The current 10 MiB single-document publisher is not a bundle loader. Add a separate registrable runtime domain with per-project origins, no editor cookies, no editor credentials and no wildcard credentialed CORS. Launch real browser-game builds as top-level documents (no editor bridge, CSS injection, history patching or media replacement). Immutable version manifests map normalized relative asset paths to content-addressed objects; publish only after all bytes and hashes are verified. Store large textures, audio, models and WASM directly in object storage with bounded resumable uploads, correct MIME, range requests, cache headers and quotas. Preserve relative paths and module workers. Reject traversal, symlink/archive bombs, conflicting normalized paths and excessive expanded sizes; avoid an arbitrary URL proxy. Private launches require scoped authorization and revocation without sharing editor cookies. Never silently make a private game public.

On dedicated runtime documents serve COOP same-origin and COEP require-corp; serve same-origin assets and require compatible CORS/CORP for dependencies. Verify crossOriginIsolated in window and workers before claiming SharedArrayBuffer or threaded WASM support. Do not apply these headers globally to the editor. Isolate service worker scope and persistent storage per project. Runtime deployment and origin configuration are prerequisites.

WebGPU: negotiate adapter features/limits in the authored engine, preserve native WebGL2 fallback where the engine supports it, never patch device creation, canvas configuration or requestAnimationFrame by default. HDR: author negotiates rgba16float and extended tone mapping, and tests actual HDR-capable output; no CSS inversion or global filter. Audio: native AudioContext, AudioWorklet, media elements, WebAudio spatial audio, engine-controlled mixing, streamed assets and user-gesture unlock; codecs are browser-dependent. Input: pointer lock, fullscreen, keyboard, touch and gamepad; no overlay intercept outside controls.

Release gates: representative multi-file Three.js/Babylon game, real Unity/Godot web export (including threaded build when supported), WebGPU compute and HDR sample, 30-minute audio/gameplay session, input/fullscreen, device loss, network failure, bundle version rollback, private access denial, and range/cache integrity. Measure cold/warm launch, frame-time p50/p95/p99, memory and audio dropouts on M1 8GB and a discrete GPU. 60fps = 16.67ms budget, not a guarantee. Record actual capabilities, browser, hardware and failing features; unsupported engines must remain explicitly unsupported. No claimed full support until this matrix passes.
