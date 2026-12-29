import type NiiVue from '@niivue/niivue/webgl2';
import type { NiiVueLocation } from '@niivue/niivue/webgl2';
import type { FocusMarker } from './focus-marker';

type Vec3 = [number, number, number];

/** Frees the WebGL context now: browsers cap live contexts and evict the oldest. */
export function destroyViewer(nv: NiiVue) {
  nv.destroy();
  nv.canvas
    ?.getContext('webgl2')
    ?.getExtension('WEBGL_lose_context')
    ?.loseContext();
}

export type FocusLocation = { mm: number[]; frac: number[]; visible: boolean };

/** Voxel fractions of the first volume. NiiVue's own `crosshairPos` is a fraction
 * of the scene box, which differs for oblique volumes. */
export function mm2frac(nv: NiiVue, mm: number[]): Vec3 {
  const dims = nv.volumes[0].dimsRAS!;
  return nv.mm2vox(mm as Vec3)!.map((v, i) => (v + 0.5) / dims[i + 1]) as Vec3;
}
export function frac2mm(nv: NiiVue, frac: number[]): Vec3 {
  const dims = nv.volumes[0].dimsRAS!;
  return nv.vox2mm(frac.map((v, i) => v * dims[i + 1] - 0.5) as Vec3)!;
}

/** Coordinates remain in NIfTI voxel fractions; interpolation changes only the viewing plane. */
export class FocusController {
  private current: Vec3 = [0.5, 0.5, 0.55];
  private target: Vec3 = [0.5, 0.5, 0.55];
  private frame = 0;
  private enabled = false;
  private visible = false;
  private bookmark: Vec3 | null = null;
  private lastNotify = 0;
  private peer: NiiVue | null = null;
  private peerBounds: (inside: boolean) => void = () => {};
  private peerWheel = (event: WheelEvent) => {
    if (this.peer) this.wheelFrom(this.peer, event);
  };
  // Setting a crosshair emits locationChange, as a click does.
  private applying = false;
  private readonly wheelCanvas: HTMLCanvasElement;
  private readonly reducedMotion = window.matchMedia(
    '(prefers-reduced-motion: reduce)',
  );

  constructor(
    private readonly render: NiiVue,
    private readonly slices: NiiVue,
    private readonly marker: Pick<FocusMarker, 'set'>,
    private readonly onLocation: (location: FocusLocation) => void,
  ) {
    slices.addEventListener('locationChange', this.onLocationChange);
    // A double-click on the volume picks a point too. When both are one viewer, this is a no-op.
    render.addEventListener('locationChange', this.onLocationChange);
    this.wheelCanvas = slices.canvas!;
    this.wheelCanvas.addEventListener('wheel', this.onWheel, {
      capture: true,
      passive: false,
    });
  }

  private onLocationChange = (event: CustomEvent<NiiVueLocation>) => {
    if (this.enabled && !this.applying)
      this.moveTo(mm2frac(this.slices, event.detail.mm));
  };

  private onPeerLocation = (event: CustomEvent<NiiVueLocation>) => {
    if (this.enabled && !this.applying) this.moveToWorld(event.detail.mm);
  };

  pause() {
    this.enabled = false;
    this.visible = false;
    cancelAnimationFrame(this.frame);
  }

  reset(frac: Vec3, reveal = false) {
    cancelAnimationFrame(this.frame);
    this.current = [...frac];
    this.target = [...frac];
    this.visible = reveal;
    this.enabled = true;
    this.apply();
    this.notify();
  }

  setBookmark(frac: number[] | null) {
    this.bookmark = frac ? ([...frac] as Vec3) : null;
    if (this.enabled) this.mark();
  }

  getWorldPoint(): number[] | null {
    return this.slices.volumes.length
      ? frac2mm(this.slices, this.current)
      : null;
  }

  redrawPeer() {
    this.peer?.drawScene();
  }

  setPeer(peer: NiiVue | null, onBounds: (inside: boolean) => void = () => {}) {
    if (this.peer) {
      this.peer.canvas?.removeEventListener('wheel', this.peerWheel, true);
      this.peer.removeEventListener('locationChange', this.onPeerLocation);
    }
    this.peer = peer;
    this.peerBounds = onBounds;
    if (!peer) return;
    peer.sliceAlignment = 'world';
    peer.addEventListener('locationChange', this.onPeerLocation);
    peer.canvas?.addEventListener('wheel', this.peerWheel, {
      capture: true,
      passive: false,
    });
    this.syncPeer();
  }

  moveToWorld(mm: number[]) {
    if (!this.slices.volumes.length || !mm.every(Number.isFinite)) return;
    // Keep the same physical point even outside the other volume's field of view.
    this.moveTo(mm2frac(this.slices, mm), false);
  }

  moveTo(frac: Vec3, clamp = true) {
    if (!this.enabled || frac.length !== 3 || !frac.every(Number.isFinite))
      return;
    cancelAnimationFrame(this.frame);
    const from = [...this.current] as Vec3;
    this.target = frac.map((v) =>
      clamp ? Math.max(0, Math.min(1, v)) : v,
    ) as Vec3;
    this.visible = true;
    if (this.reducedMotion.matches) {
      this.current = [...this.target];
      this.apply();
      this.notify();
      return;
    }
    const started = performance.now();
    const duration = 110;
    // Reset the native immediate click before the next browser paint, then glide to its exact target.
    this.apply();
    const tick = (now: number) => {
      if (!this.enabled) return;
      const progress = Math.min(1, (now - started) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      this.current =
        progress === 1
          ? [...this.target]
          : (from.map((v, i) => v + (this.target[i] - v) * eased) as Vec3);
      this.apply();
      if (now - this.lastNotify > 45 || progress === 1) {
        this.notify();
        this.lastNotify = now;
      }
      if (progress < 1) this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }

  private onWheel = (event: WheelEvent) => this.wheelFrom(this.slices, event);

  private wheelFrom(nv: NiiVue, event: WheelEvent) {
    if (
      !this.enabled ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey ||
      !event.deltaY
    )
      return;
    const canvas = nv.canvas!;
    const rect = canvas.getBoundingClientRect();
    const at = nv.clientToCanvas(event.clientX, event.clientY);
    const tile = at && nv.hitTest(at[0], at[1]);
    if (!tile || tile.isRender) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const axis = [2, 1, 0][tile.sliceType];
    const dim = nv.volumes[0].dimsRAS![axis + 1];
    const pixels =
      event.deltaY *
      (event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? rect.height : 1);
    const voxels = Math.max(-4, Math.min(4, pixels / 50));
    if (nv.sliceAlignment === 'world') {
      const world = frac2mm(this.slices, this.target);
      world[axis] += voxels; // 1 mm per 50px, without oblique-axis drift.
      if (mm2frac(nv, world).some((v) => v < 0 || v > 1)) return;
      this.moveToWorld(world);
      return;
    }
    const next = [...this.target] as Vec3;
    next[axis] = Math.max(
      0.5 / dim,
      Math.min(1 - 0.5 / dim, next[axis] + voxels / dim),
    );
    this.moveTo(next);
  }

  private syncPeer() {
    if (!this.peer?.volumes.length || !this.slices.volumes.length) return;
    const mm = frac2mm(this.slices, this.current);
    this.setCrosshair(this.peer, mm);
    this.peerBounds(mm2frac(this.peer, mm).every((v) => v >= 0 && v <= 1));
  }

  // crosshairPos, not setCrosshairPos(mm): that one clamps to the volume.
  private setCrosshair(nv: NiiVue, mm: Vec3) {
    this.applying = true;
    nv.crosshairPos = nv.vox2frac(nv.mm2vox(mm)!);
    this.applying = false;
  }

  private mark() {
    this.marker.set(
      this.visible ? frac2mm(this.render, this.current) : null,
      this.bookmark && frac2mm(this.render, this.bookmark),
    );
  }

  /** Also call after a mesh resizes the scene box, which moves the crosshair. */
  apply() {
    const mm = frac2mm(this.slices, this.current);
    this.setCrosshair(this.slices, mm);
    if (this.render !== this.slices) this.setCrosshair(this.render, mm);
    this.mark();
    this.syncPeer();
  }

  private notify() {
    this.onLocation({
      mm: frac2mm(this.slices, this.current),
      frac: [...this.current],
      visible: this.visible,
    });
  }

  dispose() {
    this.pause();
    this.setPeer(null);
    this.wheelCanvas.removeEventListener('wheel', this.onWheel, true);
    this.slices.removeEventListener('locationChange', this.onLocationChange);
    this.render.removeEventListener('locationChange', this.onLocationChange);
  }
}
