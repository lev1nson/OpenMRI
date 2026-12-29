'use client';
import { useEffect, useRef, useState } from 'react';
import type NiiVue from '@niivue/niivue/webgl2';
import {
  destroyViewer,
  FocusController,
  frac2mm,
  mm2frac,
} from './focus-controller';
import { FocusMarker } from './focus-marker';
import type { Vec3 } from '@/lib/focus-timeline';
export type CameraState = {
  azimuth: number;
  elevation: number;
  scale: number;
  pan: [number, number, number, number];
};
export type TimelineView = 'all' | 'axial' | 'coronal' | 'sagittal' | 'volume';
const snapshot = (n: NiiVue): CameraState => ({
  azimuth: n.azimuth,
  elevation: n.elevation,
  scale: n.scaleMultiplier,
  pan: [...n.pan2Dxyzmm] as CameraState['pan'],
});
const focusRegion = ([x, y, z]: Vec3, radius: number) =>
  new File(
    [
      JSON.stringify({
        nodeScale: 1,
        nodeColormap: 'hot',
        nodeMaxColor: 1,
        nodes: [{ name: '', x, y, z, colorValue: 0.65, sizeValue: radius }],
        edges: [],
      }),
    ],
    'focus-region.jcon',
  );
export default function TimelineVolume(props: {
  url: string;
  range: number[];
  label: string;
  point: Vec3 | null;
  radius: number;
  cut: boolean;
  crop: boolean;
  camera: CameraState;
  view: TimelineView;
  onPoint: (p: Vec3) => void;
  onCamera: (c: CameraState) => void;
  onReady?: (ready: boolean, thumbnail?: string) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null),
    nv = useRef<NiiVue | null>(null),
    focus = useRef<FocusController | null>(null);
  const current = useRef(props);
  useEffect(() => {
    current.current = props;
  }, [props]);
  const appliedEngine = useRef<NiiVue | null>(null);
  const emittedPoint = useRef<Vec3 | null>(null);
  const applying = useRef(false),
    lastCamera = useRef('');
  const [status, setStatus] = useState('Opening the volume…'),
    [failed, setFailed] = useState(false),
    [loaded, setLoaded] = useState(0),
    [regionLoads, setRegionLoads] = useState(0);
  useEffect(() => {
    let alive = true,
      finished = false,
      engine: NiiVue | null = null,
      controller: FocusController | null = null,
      marker: FocusMarker | null = null,
      frame = 0;
    const dispose = () => {
      controller?.dispose();
      marker?.dispose();
      if (engine) destroyViewer(engine);
    };
    async function load() {
      setStatus('Opening the volume…');
      setFailed(false);
      current.current.onReady?.(false);
      const { default: NiiVue } = await import('@niivue/niivue/webgl2');
      if (!alive || !canvas.current) return;
      engine = new NiiVue({
        crosshairColor: [1, 0.72, 0.16, 1],
        crosshairGap: 5,
        sliceAlignment: 'world',
        isRadiological: true,
        isSagittalNoseLeft: false,
        devicePixelRatio: 1,
        fontMinSize: 11,
        clipPlaneColor: [0, 0, 0, 0],
        isDragDropEnabled: false,
        placeholderText: '',
      });
      await engine.attachToCanvas(canvas.current);
      if (!alive) return;
      await engine.loadVolumes([
        {
          url: props.url,
          name: 'timeline.nii.gz',
          colormap: 'gray',
          calMin: props.range[0],
          calMax: props.range[1],
        },
      ]);
      if (!alive) return;
      nv.current = engine;
      emittedPoint.current = null;
      marker = new FocusMarker(engine);
      controller = new FocusController(engine, engine, marker, (location) => {
        if (!applying.current && location.visible) {
          emittedPoint.current = location.mm as Vec3;
          current.current.onPoint(location.mm as Vec3);
        }
      });
      focus.current = controller;
      const tick = () => {
        if (!alive || !engine) return;
        const camera = snapshot(engine),
          key = JSON.stringify(camera);
        if (key !== lastCamera.current) {
          lastCamera.current = key;
          current.current.onCamera(camera);
        }
        frame = requestAnimationFrame(tick);
      };
      // Effects below initialize geometry before the camera observer begins.
      lastCamera.current = JSON.stringify(snapshot(engine));
      setLoaded((n) => n + 1);
      setStatus('');
      frame = requestAnimationFrame(tick);
      current.current.onReady?.(true);
    }
    void load()
      .catch((e) => {
        if (alive) {
          setFailed(true);
          setStatus(e instanceof Error ? e.message : String(e));
        }
      })
      .finally(() => {
        finished = true;
        if (!alive) dispose();
      });
    return () => {
      alive = false;
      cancelAnimationFrame(frame);
      focus.current = null;
      nv.current = null;
      current.current.onReady?.(false);
      if (finished) dispose();
    };
  }, [props.url, props.range]);
  useEffect(() => {
    const n = nv.current;
    if (!n) return;
    // The flag also hides the crosshair on 2D slices, so only a lone 3D view clears it.
    n.is3DCrosshairVisible = props.view !== 'volume';
    if (props.view === 'all')
      n.customLayout = [
        { sliceType: 4, position: [0, 0, 0.58, 1] },
        { sliceType: 0, position: [0.58, 0, 0.42, 1 / 3] },
        { sliceType: 1, position: [0.58, 1 / 3, 0.42, 1 / 3] },
        { sliceType: 2, position: [0.58, 2 / 3, 0.42, 1 / 3] },
      ];
    else
      n.customLayout = [
        {
          sliceType: { axial: 0, coronal: 1, sagittal: 2, volume: 4 }[
            props.view
          ],
          position: [0, 0, 1, 1],
        },
      ];
    n.drawScene();
  }, [props.view, loaded]);
  useEffect(() => {
    const n = nv.current,
      f = focus.current;
    if (!n || !f) return;
    applying.current = true;
    if (props.point) {
      const existing = emittedPoint.current;
      // Echoes of this controller's animation must not cancel its next frame.
      if (
        appliedEngine.current !== n ||
        !existing ||
        existing.some((v, i) => Math.abs(v - props.point![i]) > 0.0001)
      )
        f.reset(mm2frac(n, props.point), true);
    } else f.reset([0.5, 0.5, 0.5], false);
    applying.current = false;
    appliedEngine.current = n;
    // A physical sphere marks the saved neighbourhood; the point marker stays visible through tissue.
    const region = n.loadMeshes(
      props.point
        ? [
            {
              url: focusRegion(props.point, props.radius),
              opacity: 0.22,
            },
          ]
        : [],
    );
    // The old sphere is already gone, which resized the scene box.
    f.apply();
    region
      .then(() => {
        if (nv.current !== n) return;
        f.apply();
        setRegionLoads((count) => count + 1);
      })
      .catch((e: unknown) => console.warn('Focus region not drawn', e));
  }, [props.point, props.radius, loaded]);
  useEffect(() => {
    const n = nv.current;
    if (!n) return;
    n.azimuth = props.camera.azimuth;
    n.elevation = props.camera.elevation;
    n.scaleMultiplier = props.camera.scale;
    n.pan2Dxyzmm = [...props.camera.pan];
    if (props.crop && props.point) {
      const lo = frac2mm(n, [0, 0, 0]),
        hi = frac2mm(n, [1, 1, 1]);
      const zoom = Math.max(
        1,
        Math.min(
          8,
          Math.max(...hi.map((v, i) => Math.abs(v - lo[i]))) /
            (props.radius * 6),
        ),
      );
      // Pan is measured from the centre of the scene box, which holds the region too.
      const { extentsMin, extentsMax } = n.model;
      n.pan2Dxyzmm = [
        ...props.point.map((v, i) => (extentsMin[i] + extentsMax[i]) / 2 - v),
        zoom,
      ] as CameraState['pan'];
    }
    lastCamera.current = JSON.stringify(snapshot(n));
    n.drawScene();
  }, [
    props.camera,
    props.crop,
    props.point,
    props.radius,
    loaded,
    regionLoads,
  ]);
  useEffect(() => {
    const n = nv.current;
    if (n) {
      n.setClipPlane(props.cut ? [0, 270, 0] : [2, 0, 0]);
      n.drawScene();
    }
  }, [props.cut, loaded]);
  useEffect(() => {
    if (!loaded) return;
    const timer = setTimeout(async () => {
      await nv.current?.whenUpdatesSettle();
      nv.current?.drawScene();
      // NiiVue draws on the next frame, whose pixels last only until it is shown.
      await new Promise(requestAnimationFrame);
      const n = nv.current;
      if (!n?.canvas) return;
      // Small local preview, never a second persistent GPU volume.
      const preview = document.createElement('canvas');
      preview.width = 240;
      preview.height = 160;
      preview.getContext('2d')?.drawImage(n.canvas, 0, 0, 240, 160);
      current.current.onReady?.(true, preview.toDataURL('image/jpeg', 0.65));
    }, 300);
    return () => clearTimeout(timer);
  }, [loaded, props.point, props.view]);
  return (
    <div className="timeline-volume">
      <canvas ref={canvas} aria-label={props.label} />
      {status && (
        <div
          className="timeline-volume-status"
          role={failed ? 'alert' : 'status'}
        >
          {status}
        </div>
      )}
    </div>
  );
}
