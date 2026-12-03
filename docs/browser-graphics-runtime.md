# Browser graphics runtime

Flow uses the browser's native rendering APIs, not its own 3D engine. Standalone HTML, fenced HTML in Markdown, and the full-page HTML player retain opaque-origin isolation. WebGL/WebGL2, WebGPU, Canvas2D, WebAssembly, OffscreenCanvas, audio and media run only where the browser provides those APIs. No GPU context is forced or patched, no default FPS cap is applied, and FPS sampling is opt-in through the expanded toolkit.

Three.js, Babylon.js, PlayCanvas, WebGL/WebGPU builds of Unity and Godot, and other browser engines may run if their generated HTML and dependencies are compatible with the sandbox. Serve external assets and modules over HTTPS with appropriate CORS. Blob/data asset fetches and blob workers are permitted. Pointer lock, fullscreen, gamepads and autoplay remain subject to browser permissions and user activation.

HDR requires an HDR-capable browser, display, compositor and authored HDR output (for example, a supported floating-point WebGPU canvas configuration). Flow cannot force HDR and the optional force-light filter changes authored colors; keep it disabled for color-critical content. Threaded WASM / SharedArrayBuffer, service workers and origin-dependent storage are not guaranteed in opaque-origin previews. Do not add allow-same-origin to the editor iframe; a future dedicated isolated hosting origin is required for workloads demanding these capabilities.

Published HTML retains its existing 10 MiB source limit; external assets are separate. This is not a guarantee of game size, performance or engine compatibility. Acceptance on real hardware must cover Chromium, Firefox and Safari; adapter/device creation, context loss, HDR output, keyboard/pointer/gamepad interaction, external textures and WASM, and sustained frame rate on a representative large game.

The existing regression suite checks frame policies and scheduling but does not replace actual browser/GPU tests.
