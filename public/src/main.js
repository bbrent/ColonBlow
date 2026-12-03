import * as THREE from 'three';
import { Game, STATE } from './game.js';
import { createHud } from './hud.js';

const canvas = document.getElementById('scene-canvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b0710);
scene.fog = new THREE.Fog(0x0b0710, 24, 60);

const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.1, 300);
camera.position.set(0, 7, 16);

const hemi = new THREE.HemisphereLight(0xfff2e0, 0x1a0d14, 0.9);
scene.add(hemi);
const key = new THREE.DirectionalLight(0xffffff, 1.1);
key.position.set(6, 14, 8);
scene.add(key);
const rim = new THREE.PointLight(0xff6699, 1.2, 60);
rim.position.set(-6, 4, -6);
scene.add(rim);
const fill = new THREE.PointLight(0xffe0cc, 0.9, 60);
fill.position.set(6, -4, 10);
scene.add(fill);

const hud = createHud();
const game = new Game({ scene, camera, hud });

hud.bindStart(() => game.startIntro());
hud.bindDaily(() => game.startDaily());
hud.bindRestart(() => {
  if (game.state === STATE.LOSE) game.retryLevel();
  else game.restartCampaign();
});
hud.bindBoost(() => game.tryBoost());
hud.showTitle();
hud.setLevelName(game.level.name);

// Unified drag-to-rotate: Pointer Events cover mouse, touch, and pen with
// the same code path, so desktop drag and mobile touch drag both "just work".
// Rotation itself is an arcball (see game.js beginDrag/updateDrag) — the
// object behaves like it's embedded in a sphere you're spinning, which
// stays reliable regardless of its current orientation.
canvas.style.touchAction = 'none';
let dragging = false;

function canvasRelative(e) {
  const rect = canvas.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top, w: rect.width, h: rect.height };
}

function onPointerDown(e) {
  if (game.state !== STATE.PLAY) return;
  dragging = true;
  canvas.setPointerCapture(e.pointerId);
  canvas.style.cursor = 'grabbing';
  const p = canvasRelative(e);
  game.beginDrag(p.x, p.y, p.w, p.h);
}
function onPointerMove(e) {
  if (!dragging) return;
  const p = canvasRelative(e);
  game.updateDrag(p.x, p.y, p.w, p.h);
}
function onPointerUp() {
  dragging = false;
  canvas.style.cursor = 'grab';
  game.endDrag();
}

canvas.addEventListener('pointerdown', onPointerDown);
canvas.addEventListener('pointermove', onPointerMove);
canvas.addEventListener('pointerup', onPointerUp);
canvas.addEventListener('pointercancel', onPointerUp);
canvas.addEventListener('pointerleave', onPointerUp);

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  game.update(dt);
  renderer.render(scene, camera);
}
animate();
