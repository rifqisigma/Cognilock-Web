import { useEffect, useRef } from 'react';
import * as THREE from 'three';

const PARTICLE_COUNT = 260;

function randomBetween(a, b) {
  return a + Math.random() * (b - a);
}

/** Draws a soft radial-gradient circle on a 2D canvas → THREE texture */
function makeCircleTexture(size = 64) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const half = size / 2;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.7)');
  grad.addColorStop(1.0, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(canvas);
}

export default function ParticleCanvas({ visible }) {
  const canvasRef = useRef(null);
  const mouseRef = useRef({ x: 0, y: 0 });
  const frameRef = useRef(null);
  const stateRef = useRef(null); // holds scene / cam / renderer / geo / etc.

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;

    // ── Renderer ──────────────────────────────────────────────────────────
    const renderer = new THREE.WebGLRenderer({ canvas: el, alpha: true, antialias: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setClearColor(0x000000, 0); // fully transparent

    // ── Scene & camera ────────────────────────────────────────────────────
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      55,
      window.innerWidth / window.innerHeight,
      0.1,
      100
    );
    camera.position.z = 3;

    // ── Geometry ──────────────────────────────────────────────────────────
    // Particles are stored as OFFSETS relative to the (lagged) cursor
    // center, with an inner exclusion radius so there's a clear empty gap
    // between the pointer and the dot ring — it's not glued to the tip of
    // the cursor.
    const GAP_RADIUS = 0.75;    // empty space right around the cursor
    const CLOUD_RADIUS = 1.75;  // outer extent of the dot ring

    const positions = new Float32Array(PARTICLE_COUNT * 3);
    const colors = new Float32Array(PARTICLE_COUNT * 3);
    const offsets = new Float32Array(PARTICLE_COUNT * 3); // relative to cursor
    const phases = new Float32Array(PARTICLE_COUNT);
    const jitterAmp = new Float32Array(PARTICLE_COUNT);
    const jitterFreq = new Float32Array(PARTICLE_COUNT);
    const radii = new Float32Array(PARTICLE_COUNT);

    // Dark palette (deep navy / charcoal / dark wine)
    const palette = [
      new THREE.Color('#1b2536'),
      new THREE.Color('#22344f'),
      new THREE.Color('#2b3a55'),
      new THREE.Color('#3a1220'),
      new THREE.Color('#4a1f2b'),
      new THREE.Color('#14161c'),
    ];

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const angle = Math.random() * Math.PI * 2;
      // even coverage of the ring area between GAP_RADIUS and CLOUD_RADIUS
      const spread = Math.sqrt(Math.random());
      const r = GAP_RADIUS + spread * (CLOUD_RADIUS - GAP_RADIUS);

      const ox = Math.cos(angle) * r;
      const oy = Math.sin(angle) * r * 0.7; // slightly flattened
      const oz = randomBetween(-0.2, 0.2);

      offsets[i * 3] = ox;
      offsets[i * 3 + 1] = oy;
      offsets[i * 3 + 2] = oz;
      radii[i] = r;
      phases[i] = Math.random() * Math.PI * 2;
      jitterAmp[i] = randomBetween(0.7, 1.4);
      jitterFreq[i] = randomBetween(0.8, 1.3);

      const c = palette[Math.floor(Math.random() * palette.length)];
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    // ── Material ───────────────────────────────────────────────────────
    const spriteTex = makeCircleTexture(64);
    const mat = new THREE.PointsMaterial({
      size: 0.04,
      map: spriteTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      sizeAttenuation: true,
    });

    const points = new THREE.Points(geo, mat);
    scene.add(points);

    stateRef.current = { renderer, scene, camera, geo, mat, spriteTex, offsets, phases };

    // ── Mouse ─────────────────────────────────────────────────────────────
    let hasMouseMoved = false;
    const onMouseMove = (e) => {
      hasMouseMoved = true;
      mouseRef.current.x = (e.clientX / window.innerWidth) * 2 - 1;
      mouseRef.current.y = (e.clientY / window.innerHeight) * -2 + 1;
    };
    window.addEventListener('mousemove', onMouseMove);

    // ── Resize ────────────────────────────────────────────────────────────
    const onResize = () => {
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(window.innerWidth, window.innerHeight);
    };
    window.addEventListener('resize', onResize);

    // ── Animation loop ────────────────────────────────────────────────────
    // The cloud's center EASES toward the cursor rather than snapping to
    // it — a slow lerp, so the dots feel like they're lazily "chasing"
    // the pointer instead of rigidly tracking it. Ripple rings still pulse
    // outward from that lagged center for the playful, alive feel.
    const FOLLOW_EASE = 0.035;   // lower = slower / floatier following
    const RING_SPACING = 8;
    const RING_SPEED = 3.0;
    const PUSH_STRENGTH = 0.12;

    // lagged center, in world units
    const center = { x: 0, y: 0 };

    let t = 0;
    let lastTime = performance.now();
    const animate = (now = performance.now()) => {
      frameRef.current = requestAnimationFrame(animate);
      const delta = Math.min((now - lastTime) / 1000, 0.05); // cap at 50ms
      lastTime = now;
      t += delta;

      // target cursor position in world units (screen center until moved)
      const targetX = hasMouseMoved ? mouseRef.current.x * 2.6 : 0;
      const targetY = hasMouseMoved ? mouseRef.current.y * 1.6 : 0;

      // ease the cloud center toward the cursor, frame-rate independent
      const ease = 1 - Math.pow(1 - FOLLOW_EASE, delta * 60);
      center.x += (targetX - center.x) * ease;
      center.y += (targetY - center.y) * ease;

      const pos = geo.attributes.position.array;

      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const ox = offsets[i * 3];
        const oy = offsets[i * 3 + 1];
        const ph = phases[i];
        const r = radii[i];

        // Gentle idle float so the cloud never looks frozen
        const fx = Math.sin(t * 0.6 + ph) * 0.02;
        const fy = Math.cos(t * 0.5 + ph * 1.2) * 0.02;

        // Ripple push, radiating outward from the lagged center
        const ang = Math.atan2(oy, ox) + Math.sin(ph) * 0.12;
        const freq = RING_SPACING * jitterFreq[i];
        const wave = Math.sin(r * freq - t * RING_SPEED + ph);
        const push = wave * PUSH_STRENGTH * jitterAmp[i];
        const rx = Math.cos(ang) * push;
        const ry = Math.sin(ang) * push;

        pos[i * 3] = center.x + ox + fx + rx;
        pos[i * 3 + 1] = center.y + oy + fy + ry;
        pos[i * 3 + 2] = offsets[i * 3 + 2];
      }

      geo.attributes.position.needsUpdate = true;
      renderer.render(scene, camera);
    };
    animate();

    // ── Cleanup ───────────────────────────────────────────────────────────
    return () => {
      cancelAnimationFrame(frameRef.current);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('resize', onResize);
      renderer.dispose();
      geo.dispose();
      mat.dispose();
      spriteTex.dispose();
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      id="particle-canvas"
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        width: '100%',
        height: '100%',
        zIndex: 0,
        pointerEvents: 'none',
        opacity: visible ? 1 : 0,
        transition: 'opacity 1.4s ease',
      }}
    />
  );
}