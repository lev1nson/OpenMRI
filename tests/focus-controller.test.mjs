import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

const source = fs.readFileSync(
  new URL('../app/focus-controller.ts', import.meta.url),
  'utf8',
);
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ES2022,
  },
}).outputText;
const { FocusController } = await import(
  `data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`
);

const patientMm = (f) => [f[0] * 210 - 100, f[1] * 190 - 90, f[2] * 160 - 80];
const patientFrac = (mm) => [
  (mm[0] + 100) / 210,
  (mm[1] + 90) / 190,
  (mm[2] + 80) / 160,
];
const close = (actual, expected) =>
  expected.forEach((v, i) =>
    assert.ok(Math.abs(v - actual[i]) < 1e-9, `${actual} != ${expected}`),
  );

/** Like NiiVue 1.0: setting the crosshair emits locationChange, as a click does. */
function fakeViewer(dims, toMm, toFrac, canvas) {
  const target = new EventTarget();
  let mm = toMm([0.5, 0.5, 0.5]);
  const click = (next) => {
    mm = next;
    target.dispatchEvent(
      Object.assign(new Event('locationChange'), { detail: { mm } }),
    );
  };
  return {
    canvas,
    volumes: [{ dimsRAS: [3, ...dims] }],
    sliceAlignment: 'image',
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    vox2mm: (vox) => toMm(vox.map((v, i) => (v + 0.5) / dims[i])),
    mm2vox: (point) => toFrac(point).map((v, i) => v * dims[i] - 0.5),
    // The scene box is not the voxel box: assigning voxel fractions would fail.
    vox2frac: (vox) => ({ scene: vox }),
    set crosshairPos({ scene }) {
      click(this.vox2mm(scene));
    },
    get mm() {
      return mm;
    },
    get frac() {
      return toFrac(mm);
    },
    click,
    clientToCanvas: (x, y) => [x, y],
    hitTest: (_x, y) => ({ isRender: false, sliceType: Math.floor(y / 200) }),
  };
}

function fixture(reducedMotion = false) {
  let sequence = 0;
  const frames = new Map();
  globalThis.requestAnimationFrame = (callback) => {
    const id = ++sequence;
    frames.set(id, callback);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => frames.delete(id);
  globalThis.window = { matchMedia: () => ({ matches: reducedMotion }) };
  let wheel;
  const marks = [];
  const locations = [];
  const canvas = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 600 }),
    addEventListener: (_, fn) => {
      wheel = fn;
    },
    removeEventListener: () => {
      wheel = null;
    },
  };
  const slices = fakeViewer([384, 320, 160], patientMm, patientFrac, canvas);
  const render = fakeViewer([384, 320, 160], patientMm, patientFrac, canvas);
  const marker = { set: (focus) => marks.push(focus) };
  const controller = new FocusController(render, slices, marker, (value) =>
    locations.push(value),
  );
  controller.reset([0.5, 0.5, 0.5]);
  const step = (offset = 300) => {
    const queued = [...frames.values()];
    frames.clear();
    for (const fn of queued) fn(performance.now() + offset);
  };
  const scroll = (y, deltaY, deltaMode = 0) => {
    let prevented = false;
    wheel({
      clientX: 100,
      clientY: y,
      deltaY,
      deltaMode,
      preventDefault: () => {
        prevented = true;
      },
      stopImmediatePropagation() {},
    });
    return prevented;
  };
  return {
    controller,
    render,
    slices,
    locations,
    marks,
    step,
    scroll,
    frames,
    wheelExists: () => !!wheel,
  };
}

test('a click in either view moves both smoothly and reaches its exact 3D patient coordinate', () => {
  const f = fixture();
  f.slices.click(patientMm([0.2, 0.7, 0.8]));
  close(f.render.frac, [0.5, 0.5, 0.5]);
  assert.equal(f.frames.size, 1);
  f.step();
  close(f.render.frac, [0.2, 0.7, 0.8]);
  close(f.slices.mm, [-58, 43, 48]);
  close(f.marks.at(-1), [-58, 43, 48]);
  assert.equal(f.locations.at(-1).visible, true);
  // A double-click on the volume moves only the render's crosshair.
  f.render.click(patientMm([0.6, 0.4, 0.3]));
  f.step();
  close(f.slices.frac, [0.6, 0.4, 0.3]);
  close(f.marks.at(-1), patientMm([0.6, 0.4, 0.3]));
  f.controller.dispose();
});

test('a new click cancels the old transition and ends only at the newest point', () => {
  const f = fixture();
  f.slices.click(patientMm([0.1, 0.1, 0.1]));
  f.step(40);
  const midway = f.render.frac;
  assert.ok(midway[0] < 0.5 && midway[0] > 0.1);
  f.slices.click(patientMm([0.9, 0.8, 0.7]));
  assert.equal(f.frames.size, 1);
  f.step();
  close(f.render.frac, [0.9, 0.8, 0.7]);
  f.controller.dispose();
});

test('wheel deltas accumulate without losing slices and map axial/coronal/sagittal to Z/Y/X', () => {
  const f = fixture();
  assert.equal(f.scroll(100, 25), true);
  f.scroll(100, 25);
  f.scroll(300, 50);
  f.scroll(500, 50);
  f.step();
  close(f.render.frac, [0.5 + 1 / 384, 0.5 + 1 / 320, 0.5 + 1 / 160]);
  f.controller.dispose();
});

test('boundaries clamp, pause cancels work, and disposal removes the wheel listener', () => {
  const f = fixture();
  f.controller.moveTo([-1, 3, 0.4]);
  f.step();
  close(f.render.frac, [0, 1, 0.4]);
  f.controller.moveTo([0.2, 0.3, 0.4]);
  f.controller.pause();
  assert.equal(f.frames.size, 0);
  f.controller.dispose();
  assert.equal(f.wheelExists(), false);
});

test('reduced motion reaches exact coordinates immediately without animation', () => {
  const f = fixture(true);
  f.controller.moveTo([0.2, 0.3, 0.4]);
  close(f.render.frac, [0.2, 0.3, 0.4]);
  assert.equal(f.frames.size, 0);
  f.controller.dispose();
});

function peerFixture(f) {
  let peerWheel;
  // A different FOV and oblique affine: copying fractions would be wrong.
  const peer = fakeViewer(
    [150, 230, 220],
    (frac) => [
      frac[0] * 150 - 75,
      frac[1] * 230 - 100 + 0.2 * (frac[2] * 220 - 110),
      frac[2] * 220 - 110,
    ],
    (mm) => [
      (mm[0] + 75) / 150,
      (mm[1] + 100 - 0.2 * mm[2]) / 230,
      (mm[2] + 110) / 220,
    ],
    {
      ...f.slices.canvas,
      addEventListener: (_, callback) => {
        peerWheel = callback;
      },
      removeEventListener: () => {
        peerWheel = null;
      },
    },
  );
  const bounds = [];
  f.controller.setPeer(peer, (value) => bounds.push(value));
  return { peer, bounds, hasWheel: () => !!peerWheel };
}

test('comparison shares physical coordinates bidirectionally across different oblique geometries', () => {
  const f = fixture(true);
  const p = peerFixture(f);
  f.controller.moveTo([0.25, 0.6, 0.7]);
  close(p.peer.mm, patientMm([0.25, 0.6, 0.7]));
  p.peer.click([21, 19, 16]);
  close(f.controller.getWorldPoint(), [21, 19, 16]);
  f.controller.setPeer(null);
  assert.equal(p.hasWheel(), false);
  f.controller.dispose();
});

test('comparison preserves out-of-field coordinates instead of substituting a clamped point', () => {
  const f = fixture(true);
  const p = peerFixture(f);
  f.controller.moveTo([1, 0.6, 0.7]);
  assert.equal(p.bounds.at(-1), false);
  close(p.peer.mm, [110, 24, 32]);
  f.controller.dispose();
});

test('world-aligned scrolling changes only its requested world axis', () => {
  const f = fixture(true);
  // An oblique primary, so this fails if voxel fractions are stepped.
  f.slices.vox2mm = (vox) => {
    const [x, y, z] = patientMm(
      vox.map((v, i) => (v + 0.5) / [384, 320, 160][i]),
    );
    return [x, y + 0.3 * z, z];
  };
  f.slices.mm2vox = ([x, y, z]) =>
    patientFrac([x, y - 0.3 * z, z]).map(
      (v, i) => v * [384, 320, 160][i] - 0.5,
    );
  f.slices.sliceAlignment = 'world';
  const before = f.controller.getWorldPoint();
  f.scroll(100, 50);
  close(f.controller.getWorldPoint(), [before[0], before[1], before[2] + 1]);
  f.controller.dispose();
});

test('non-finite coordinates are rejected', () => {
  const f = fixture(true);
  f.controller.moveTo([0.2, 0.3, 0.4]);
  f.controller.moveTo([NaN, 0.2, 0.3]);
  close(f.render.frac, [0.2, 0.3, 0.4]);
  f.controller.dispose();
});
