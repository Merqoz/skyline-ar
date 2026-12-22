// ---------------------------------------------------------------------------
// Rear camera feed. Requires HTTPS (or localhost).
//
// Zoom is the picture enlarged about its middle (setZoom): Safari on an
// iPhone lets no page zoom the camera itself, and an enlarged picture is
// exactly 1/zoom of the field of view at 1×, so the drawn lines (focalPx ×
// zoom) and Align's picture (captureFrame's crop) stay true at any zoom.
//
// On iPhones the back camera a page gets can be one of the lens-switching
// ones ("Back Dual Wide Camera", "Back Triple Camera"), which change lens —
// and field of view — by themselves as the light or distance changes. When
// the plain 1× camera can be told apart by its name, it is used instead.
// ---------------------------------------------------------------------------

import { lensOf, readCamera, sortCameras } from './device.js';

/**
 * Vertical field of view actually visible on screen, in degrees.
 *
 * Phone cameras don't report their FOV, but the main rear camera is close to
 * a 26 mm-equivalent lens on nearly every handset, which is ~67° across the
 * frame's long axis. From that we can derive what the screen really shows:
 * CSS `object-fit: cover` scales the video to fill and crops the overflow, so
 * the visible fraction of the frame height decides the vertical FOV. Getting
 * this right up front means the drawn contour is already close to the correct
 * width before the user pinches anything.
 */
export function estimateVerticalFov(videoW, videoH, screenW, screenH, longAxisFovDeg = 67) {
  if (!videoW || !videoH || !screenW || !screenH) return null;
  const D = Math.PI / 180;
  // FOV across the frame's height: the long-axis value, or the short-axis
  // value derived from it through the pinhole relation.
  const isTall = videoH >= videoW;
  const longFov = longAxisFovDeg * D;
  const fullV = isTall
    ? longFov
    : 2 * Math.atan(Math.tan(longFov / 2) * (videoH / videoW));
  const scale = Math.max(screenW / videoW, screenH / videoH);   // cover
  const visibleFrac = Math.min(1, (screenH / scale) / videoH);
  return 2 * Math.atan(Math.tan(fullV / 2) * visibleFrac) / D;
}

export class Camera {
  constructor(videoEl) {
    this.video = videoEl;
    this.stream = null;
    this.zoom = 1;
    this.info = null;          // readCamera's answer: the camera's name, picture size, zoom range, the cameras on the back
    this.switchedFrom = null;  // the lens-switching camera given first, when the plain one was taken instead
  }

  /** The video track in use, or null. */
  get track() { return this.stream?.getVideoTracks?.()[0] ?? null; }

  async start() {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Camera API unavailable — are you on HTTPS?');
    }
    const attempts = [
      { video: { facingMode: { exact: 'environment' }, width: { ideal: 1920 } }, audio: false },
      { video: { facingMode: 'environment' }, audio: false },
      { video: true, audio: false },
    ];
    let lastErr = null;
    for (const c of attempts) {
      try {
        this.stream = await navigator.mediaDevices.getUserMedia(c);
        break;
      } catch (e) { lastErr = e; }
    }
    if (!this.stream) {
      throw new Error(lastErr?.name === 'NotAllowedError'
        ? 'Camera permission denied.'
        : 'No usable camera found.');
    }
    await this._preferPlain(attempts);
    this.video.srcObject = this.stream;
    this.video.classList.add('on');
    this.setZoom(1);
    await this.video.play().catch(() => {});
    await this.ready();
    this.info = await readCamera(this.track).catch(() => null);
    if (this.info && this.switchedFrom) this.info.switchedFrom = this.switchedFrom;
  }

  /**
   * Given a lens-switching or ultra-wide back camera, take the plain 1× one
   * when its name gives it away — and only if it really faces backwards;
   * otherwise keep what was given (the stream is opened again as before).
   */
  async _preferPlain(attempts) {
    const t = this.track;
    if (!t || lensOf(t.label) === 'wide' || !navigator.mediaDevices?.enumerateDevices) return;
    let cams;
    try { cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput'); } catch { return; }
    const wide = sortCameras(cams.map(d => d.label)).wide;
    const dev = wide && cams.find(d => d.label === wide);
    if (!dev?.deviceId) return;
    const first = t.label;
    this.stream.getTracks().forEach(x => x.stop());       // one camera at a time on a phone
    try {
      const s2 = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: dev.deviceId }, width: { ideal: 1920 } }, audio: false });
      const facing = s2.getVideoTracks()[0]?.getSettings?.().facingMode;
      if (facing && facing !== 'environment') throw new Error('not the back camera');
      this.stream = s2;
      this.switchedFrom = first;
      return;
    } catch (e) {
      console.warn('[SkylineAR] camera: the plain one would not open; back to', first, e);
    }
    this.stream = null;
    for (const c of attempts) {
      try { this.stream = await navigator.mediaDevices.getUserMedia(c); break; } catch { /* the next */ }
    }
    if (!this.stream) throw new Error('No usable camera found.');
  }

  /**
   * Enlarge the picture about its middle (1 = as the camera sees). The drawn
   * world follows through focalPx (× app.zoom) and Align's picture through
   * captureFrame (cropped by the same zoom).
   */
  setZoom(z = 1) {
    this.zoom = Math.max(1, z);
    this.video.style.transform = this.zoom > 1.0001 ? `scale(${this.zoom.toFixed(4)})` : '';
  }

  /** Resolve once the video reports real dimensions (needed for FOV maths). */
  ready(timeoutMs = 4000) {
    if (this.video.videoWidth) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => { clearTimeout(t); this.video.removeEventListener('loadedmetadata', done); resolve(); };
      const t = setTimeout(done, timeoutMs);
      this.video.addEventListener('loadedmetadata', done, { once: true });
    });
  }

  /**
   * Best-guess vertical FOV of what is on screen right now (at 1× zoom), or
   * null. longAxisFovDeg: the lens's field of view across the frame's long
   * side, when the phone is known (device.js); else the usual 26 mm lens.
   */
  estimateFov(screenW, screenH, longAxisFovDeg = 67) {
    return estimateVerticalFov(this.video.videoWidth, this.video.videoHeight, screenW, screenH, longAxisFovDeg);
  }

  stop() {
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.video.classList.remove('on');
    this.setZoom(1);
  }
}
