// ---------------------------------------------------------------------------
// Rear camera feed. Requires HTTPS (or localhost).
// ---------------------------------------------------------------------------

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
  }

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
    this.video.srcObject = this.stream;
    this.video.classList.add('on');
    await this.video.play().catch(() => {});
    await this.ready();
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

  /** Best-guess vertical FOV of what is on screen right now, or null. */
  estimateFov(screenW, screenH) {
    return estimateVerticalFov(this.video.videoWidth, this.video.videoHeight, screenW, screenH);
  }

  stop() {
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.video.classList.remove('on');
  }
}
