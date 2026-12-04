# HTML Toolkit runtime

- The toolkit is disabled unless the new preference is explicitly enabled. Previous automatic defaults are not treated as consent. The existing keyboard shortcut can temporarily show or hide the toolkit only after settings explicitly enable it.
- Titles are inferred from the HTML title element in the first 12,000 characters; the stored file identifier and hosting API are unchanged. Manually renamed pages keep their sidebar titles.
- The default rendering path never wraps requestAnimationFrame or runs the FPS sampler. The opt-in cap admits every callback on the same accepted display frame. Diagnostics are measured only while the expanded toolkit is visible; the figure is display callback cadence, not GPU render throughput.
- Full-page and editor previews delegate fullscreen, autoplay, picture-in-picture and gamepad where the browser permits. They retain opaque-origin sandboxing, preserve native graphics APIs, and allow blob/data fetches for compatible assets and workers. No pixel readback or forced canvas format is used. Existing opt-in appearance inversion can change HDR presentation.
- In the editor preview, native media controls requested by an author are replaced with accessible shadow-DOM controls: play/pause, time, seek, mute, volume, fullscreen. Existing custom players and animated images are left alone. The full-page player preserves native media controls and skips the color sampler unless explicit appearance inversion is enabled; its chrome stays light. Animated GIFs are not seekable through HTMLMediaElement.
- Source remains in srcdoc, with bounded prefix inspection rather than whole-document DOM parsing. The existing public upload limit, external asset CORS, secure context availability, browser GPU scheduling, memory and cross-origin isolation still apply. WebGL2/WebGPU/HDR are capability-dependent, not guaranteed. SharedArrayBuffer / threaded engines require a separately isolated runtime origin and headers; this patch deliberately leaves backend and security boundaries intact.

## Browser acceptance checklist (manual; hardware required)

1. Open a large local HTML revision and a hosted preview; compare document titles and verify the toolkit is absent by default.
2. Exercise fullscreen/pointer lock/gamepad with a WebGL2 scene, external GLB assets and module workers. Test independent animation callbacks with cap off/on.
3. On supported HTTPS hardware, run WebGPU sample scenes and an extended-tone-mapping HDR sample. Compare with the original page. Verify that a lost context/device is reported and recoverable by the authored app.
4. Play an MP4/WebM with native controls requested; test seek, keyboard controls, mute, volume, fullscreen, dynamically inserted videos, and existing custom players. Verify a GIF continues animating unchanged.
5. Check local large-file and public upload boundaries, memory, editor responsiveness and repeated reloads. Do not claim performance or hardware compatibility before measuring it.
