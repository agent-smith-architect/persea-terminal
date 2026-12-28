export function dbFS(samples: Float32Array): number {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return 10 * Math.log10(Math.max(1e-10, sum / samples.length));
}

// The recorder runs ahead of classification so the attack of the first word
// is already in the clip when the speech threshold is confirmed.
export class DictationVAD {
  private floor = -54;
  private loudSince?: number;
  private lastVoice = 0;
  private speaking = false;
  private flatSince = 0;
  private flatLevel = -Infinity;
  private flatFrames = 0;
  private firstEnergy?: number;
  voiced = false;
  // Noise suppression can deliver exact zeros even on a healthy clock.
  allZeroOnly = true;

  get hasEnergy(): boolean { return this.firstEnergy !== undefined; }

  recover(elapsed: number): void {
    // The encoder kept the phrase. Only consecutive observations and the
    // duration of the pause became unreliable during the interruption.
    this.loudSince = undefined;
    this.speaking = false;
    this.flatFrames = 0;
    this.flatLevel = -Infinity;
    if (this.voiced) this.lastVoice = elapsed;
  }

  sample(db: number, elapsed: number, allZero = false, liveElapsed = elapsed): "continue" | "rotate" | "idle" {
    if (!allZero) this.allZeroOnly = false;
    // A fan just above onset can otherwise hold the speech gate open
    // forever. Require many consecutive, nearly identical quiet frames.
    // Never unclassify a phrase that preceded the stationary interval.
    if (Math.abs(db - this.flatLevel) > 1.5) {
      this.flatLevel = db;
      this.flatSince = elapsed;
      this.flatFrames = 0;
    }
    this.flatFrames++;
    if (db <= -32 && this.flatFrames >= 30 && elapsed - this.flatSince >= 1600) {
      this.floor += 0.15 * (db - this.floor);
      if (this.firstEnergy !== undefined && this.firstEnergy >= this.flatSince) {
        this.voiced = false;
        this.firstEnergy = undefined;
      }
      this.speaking = false;
      this.loudSince = undefined;
    }
    const threshold = Math.max(-42, this.floor + 12);
    if (db >= threshold - (this.speaking ? 5 : 0)) {
      this.firstEnergy ??= elapsed;
      this.loudSince ??= elapsed;
      if (elapsed - this.loudSince >= 120) {
        this.voiced = this.speaking = true;
        this.lastVoice = elapsed;
      }
    } else {
      this.speaking = false;
      this.loudSince = undefined;
      this.floor += 0.04 * (Math.max(-75, db) - this.floor);
    }
    if (!this.voiced && liveElapsed >= 30_000 && this.loudSince === undefined) return "idle";
    if (liveElapsed >= 45_000 || (this.voiced && elapsed >= 1000 && this.loudSince === undefined
      && elapsed - this.lastVoice >= (liveElapsed >= 30_000 ? 200 : 800))) return "rotate";
    return "continue";
  }
}
