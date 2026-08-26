// ---------------------------------------------------------------------------
// Rear camera feed. Requires HTTPS (or localhost).
// ---------------------------------------------------------------------------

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
  }

  stop() {
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.video.classList.remove('on');
  }
}
