'use client';

import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, RotateCcw } from 'lucide-react';
import type NiiVue from '@niivue/niivue/webgl2';
import type { CustomLayoutTile } from '@niivue/niivue/webgl2';
import { destroyViewer, type FocusController } from './focus-controller';

type CompareSeries = {
  id: string;
  url: string;
  label: string;
  displayRange: number[];
};
const sliceNames = ['Axial', 'Coronal', 'Sagittal'];
/** Axial, coronal and sagittal, top to bottom. */
export const sliceThirds: CustomLayoutTile[] = [0, 1, 2].map((sliceType) => ({
  sliceType,
  position: [0, sliceType / 3, 1, 1 / 3],
}));
export default function ComparePane({
  series,
  focus,
  onCanvas,
}: {
  series: CompareSeries;
  focus: FocusController;
  onCanvas: (canvas: HTMLCanvasElement | null) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [inside, setInside] = useState(true);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    let nv: NiiVue | null = null;
    let settled = false;
    let released = false;
    function release() {
      if (!nv || released) return;
      released = true;
      destroyViewer(nv);
    }
    async function load() {
      setLoading(true);
      setError('');
      const { default: NiiVue } = await import('@niivue/niivue/webgl2');
      if (!active || !canvas.current) return;
      nv = new NiiVue({
        crosshairColor: [1, 0.77, 0.4, 0.85],
        crosshairGap: 6,
        sliceAlignment: 'world',
        isRadiological: true,
        isSagittalNoseLeft: false,
        devicePixelRatio: 1,
        fontMinSize: 12,
        fontScale: 0.3,
        isOrientCubeVisible: false,
        isDragDropEnabled: false,
        placeholderText: '',
      });
      await nv.attachToCanvas(canvas.current);
      if (!active) return;
      nv.customLayout = sliceThirds;
      await nv.loadVolumes([
        {
          url: series.url.startsWith('/api/')
            ? series.url
            : `/api/${series.url}`,
          name: `${series.id}.nii.gz`,
          colormap: 'gray',
          calMin: series.displayRange[0],
          calMax: series.displayRange[1],
        },
      ]);
      if (!active) return;
      focus.setPeer(nv, setInside);
      onCanvas(canvas.current);
      setLoading(false);
    }
    load()
      .catch((e) => {
        if (active) {
          setError(e instanceof Error ? e.message : String(e));
          setLoading(false);
        }
      })
      .finally(() => {
        settled = true;
        if (!active) release();
      });
    return () => {
      active = false;
      focus.setPeer(null);
      onCanvas(null);
      if (settled) release();
    };
  }, [series, focus, retry, onCanvas]);
  return (
    <div className="compare-pane">
      <canvas
        key={retry} // Cleanup loses the WebGL context, so a retry needs a new canvas.
        ref={canvas}
        aria-label={`Slices of the comparison series ${series.label}. Clicks and scrolling are linked to the main series.`}
      />
      {sliceNames.map((name, i) => (
        <div className={`slice-overlay slice-${i}`} key={name}>
          <span className="slice-label">
            <span>{String(i + 1).padStart(2, '0')}</span>
            {name}
          </span>
        </div>
      ))}
      {loading && (
        <div className="compare-status">
          <LoaderCircle size={24} className="spin" />
          <span>Opening the second series</span>
        </div>
      )}
      {error && (
        <div className="compare-status" role="alert">
          <span>The series could not be opened</span>
          <small>{error}</small>
          <button
            className="text-button"
            onClick={() => setRetry((v) => v + 1)}
          >
            <RotateCcw size={14} />
            Retry
          </button>
        </div>
      )}
      {!loading && !error && !inside && (
        <output className="outside-volume">Point is outside this series</output>
      )}
    </div>
  );
}
