import type {
  ShotClass,
  SwingPhase,
  TrackingDiagnosticsSnapshot,
  TrackingHealthState,
} from './types';

export interface RuntimeDiagnosticMeta {
  poseDetected: boolean;
  lastTimestampMs: number;
  lastError: string | null;
  sessionId: number;
  videoReadyState: number;
  videoWidth: number;
  videoHeight: number;
  streamStatus: TrackingDiagnosticsSnapshot['streamStatus'];
  landmarkerStatus: TrackingDiagnosticsSnapshot['landmarkerStatus'];
  delegate: TrackingDiagnosticsSnapshot['delegate'];
  permissionStatus: TrackingDiagnosticsSnapshot['permissionStatus'];
  sideOnDetected?: boolean;
}

export class TrackingDiagnosticsTracker {
  private frameTimes: number[] = [];
  private avgInferenceMs = 0;
  private lastShotClass: ShotClass | null = null;
  private lastTiming: string | null = null;
  private lastDeliveryId: number | null = null;

  public reset() {
    this.frameTimes = [];
    this.avgInferenceMs = 0;
    this.lastShotClass = null;
    this.lastTiming = null;
    this.lastDeliveryId = null;
  }

  public recordShot(shotClass: ShotClass, timing: string, deliveryId: number) {
    this.lastShotClass = shotClass;
    this.lastTiming = timing;
    this.lastDeliveryId = deliveryId;
  }

  public recordFrame(
    timestampMs: number,
    inferenceMs: number,
    frameAgeMs: number,
    droppedFrames: number,
    health: TrackingHealthState,
    internalScore: number,
    swingPhase: SwingPhase,
    runtimeLabel: string,
    meta?: Partial<RuntimeDiagnosticMeta>
  ): TrackingDiagnosticsSnapshot {
    this.frameTimes.push(timestampMs);
    while (this.frameTimes.length > 0 && timestampMs - this.frameTimes[0] > 1000) {
      this.frameTimes.shift();
    }
    if (inferenceMs > 0) {
      this.avgInferenceMs =
        this.avgInferenceMs === 0 ? inferenceMs : this.avgInferenceMs * 0.8 + inferenceMs * 0.2;
    }

    return {
      fps: this.frameTimes.length,
      inferenceMs: Math.round(this.avgInferenceMs * 10) / 10,
      frameAgeMs: Math.round(frameAgeMs),
      droppedFrames,
      health,
      internalScore,
      swingPhase,
      runtimeLabel,
      lastShotClass: this.lastShotClass,
      lastTiming: this.lastTiming,
      lastDeliveryId: this.lastDeliveryId,
      poseDetected: meta?.poseDetected ?? health !== 'LOST',
      lastTimestampMs: Math.round(meta?.lastTimestampMs ?? timestampMs),
      lastError: meta?.lastError ?? null,
      sessionId: meta?.sessionId ?? 0,
      videoReadyState: meta?.videoReadyState ?? 0,
      videoWidth: meta?.videoWidth ?? 0,
      videoHeight: meta?.videoHeight ?? 0,
      streamStatus: meta?.streamStatus ?? 'none',
      landmarkerStatus: meta?.landmarkerStatus ?? 'uninitialized',
      delegate: meta?.delegate ?? 'UNKNOWN',
      permissionStatus: meta?.permissionStatus ?? 'unknown',
      sideOnDetected: meta?.sideOnDetected ?? false,
    };
  }
}
