import type NiiVue from '@niivue/niivue/webgl2';
import type { OverlayFrame } from '@niivue/niivue/webgl2';
import {
  buildRect,
  sharedDefaultFont,
  UIKitPointLabelOverlay,
  UIKitRectOverlay,
} from '@niivue/uikit';

type Mm = [number, number, number];
type Color = [number, number, number, number];
const amber: Color = [1, 0.77, 0.4, 1];
const mint: Color = [0.65, 0.95, 0.78, 0.95];

/** Focus and bookmark markers, drawn into the 3D render's own frame so they track orbit and export. */
export class FocusMarker {
  private focus: Mm | null = null;
  private bookmark: Mm | null = null;
  private label: UIKitPointLabelOverlay | null = null;
  private disposed = false;
  private readonly rects = new UIKitRectOverlay();
  private readonly unregister: () => void;

  constructor(private readonly nv: NiiVue) {
    this.unregister = nv.registerOverlayRenderer(this);
    sharedDefaultFont()
      .then((font) => {
        if (this.disposed) return;
        this.label = new UIKitPointLabelOverlay(font, (mm) =>
          this.project([...mm]),
        );
        this.nv.drawScene();
      })
      .catch(() => {
        /* The marker still draws without its caption. */
      });
  }

  set(focus: Mm | null, bookmark: Mm | null) {
    this.focus = focus;
    this.bookmark = bookmark;
    this.nv.drawScene();
  }

  /** Null without a 3D tile, or outside it: a zoomed point could land on a slice. */
  private project(mm: Mm) {
    const at = this.nv.mmToRenderCanvas(mm);
    return at && this.nv.hitTest(at[0], at[1])?.isRender ? at : null;
  }

  /** Leader end: away from the tile's centre, or inward where the caption would cross its edge. */
  private captionAnchor(at: [number, number], dpr: number): [number, number] {
    const tile = this.nv.hitTest(at[0], at[1])!.tileIndex;
    const [left, top, width, height] =
      this.nv.getScreenTiles()[tile].leftTopWidthHeight!;
    const end = (value: number, start: number, size: number, room: number) => {
      const outward = value > start + size / 2 ? 1 : -1;
      const gap = outward > 0 ? start + size - value : value - start;
      return value + (gap < room * dpr ? -outward : outward) * 42 * dpr;
    };
    return [end(at[0], left, width, 120), end(at[1], top, height, 64)];
  }

  drawOverlay(frame: OverlayFrame) {
    const disc = (mm: Mm | null, color: Color) => {
      const at = mm && this.project(mm);
      if (!at) return [];
      const circle = (r: number, fill: Color, borderWidth = 0) => {
        const radius = r * frame.dpr;
        return buildRect({
          x: at[0] - radius,
          y: at[1] - radius,
          width: 2 * radius,
          height: 2 * radius,
          radius,
          fill,
          border: color,
          borderWidth: borderWidth * frame.dpr,
        });
      };
      return [
        circle(19, [color[0], color[1], color[2], 0.1]),
        circle(10, [0.025, 0.035, 0.04, 0.85], 2),
        circle(2.5, color),
      ];
    };
    const at = this.focus && this.project(this.focus);
    this.label?.setLabels(
      this.focus && at
        ? [
            {
              mm: this.focus,
              text: 'FOCUS',
              anchor: this.captionAnchor(at, frame.dpr),
              sizePx: 16,
              thickness: 1,
              markerSize: 0,
              lineColor: amber,
              textColor: amber,
            },
          ]
        : [],
    );
    this.label?.drawOverlay(frame);
    this.rects.setRects([
      ...disc(this.bookmark, mint),
      ...disc(this.focus, amber),
    ]);
    this.rects.drawOverlay(frame);
  }

  dispose() {
    this.disposed = true;
    this.unregister();
    this.label?.destroy();
    this.rects.destroy();
  }
}
