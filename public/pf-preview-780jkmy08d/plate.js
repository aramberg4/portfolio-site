import * as THREE from 'three';
  import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

  const stage = document.getElementById('plate-stage');
  const canvas = stage.querySelector('canvas');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  } catch (err) {
    stage.classList.add('no-webgl');
    throw err;
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
  camera.position.set(0, 0, 4.6);

  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a97b0, 0.6));
  const key = new THREE.DirectionalLight(0xffffff, 1.6);
  key.position.set(3, 4, 5);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xa9bcff, 0.8);
  rim.position.set(-4, -1, -3);
  scene.add(rim);

  // ---- Recessed chamber filter plate, built from simple shapes ----
  const S = 1.6;          // outer size
  const T = 0.1;          // frame thickness
  const TC = 0.04;        // chamber floor thickness (the recess)
  const C = S / 2 - 0.15; // chamber half-size
  const CH = 0.22;        // chamber corner chamfer

  const pp = new THREE.MeshStandardMaterial({ color: 0xD9D4C3, roughness: 0.62, metalness: 0, envMapIntensity: 0.6 });
  const ppDark = new THREE.MeshStandardMaterial({ color: 0xC9C3B0, roughness: 0.7, metalness: 0, envMapIntensity: 0.5 });
  const rubber = new THREE.MeshStandardMaterial({ color: 0x1d2230, roughness: 0.5, metalness: 0 });

  function roundedRect(path, x, y, w, h, r) {
    path.moveTo(x + r, y);
    path.lineTo(x + w - r, y); path.quadraticCurveTo(x + w, y, x + w, y + r);
    path.lineTo(x + w, y + h - r); path.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    path.lineTo(x + r, y + h); path.quadraticCurveTo(x, y + h, x, y + h - r);
    path.lineTo(x, y + r); path.quadraticCurveTo(x, y, x + r, y);
    return path;
  }
  function chamber(path) {
    path.moveTo(-C + CH, -C); path.lineTo(C - CH, -C); path.lineTo(C, -C + CH);
    path.lineTo(C, C - CH); path.lineTo(C - CH, C); path.lineTo(-C + CH, C);
    path.lineTo(-C, C - CH); path.lineTo(-C, -C + CH); path.closePath();
    return path;
  }
  function circle(r, x = 0, y = 0) {
    const p = new THREE.Path(); p.absarc(x, y, r, 0, Math.PI * 2, true); return p;
  }
  function extrude(shape, depth, bevel = 0.006) {
    const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 32 });
    g.translate(0, 0, -depth / 2);
    return g;
  }

  const plate = new THREE.Group();

  // Sealing frame with the four corner ports
  const frame = roundedRect(new THREE.Shape(), -S / 2, -S / 2, S, S, 0.05);
  frame.holes.push(chamber(new THREE.Path()));
  const P = S / 2 - 0.11;
  [[P, P], [-P, P], [P, -P], [-P, -P]].forEach(([x, y]) => frame.holes.push(circle(0.045, x, y)));
  plate.add(new THREE.Mesh(extrude(frame, T), pp));

  // Recessed chamber floor with the center feed hole
  const floor = chamber(new THREE.Shape());
  floor.holes.push(circle(0.1));
  plate.add(new THREE.Mesh(extrude(floor, TC, 0.003), ppDark));

  // Raised feed boss around the center hole
  const boss = new THREE.Shape(); boss.absarc(0, 0, 0.16, 0, Math.PI * 2, false);
  boss.holes.push(circle(0.1));
  plate.add(new THREE.Mesh(extrude(boss, T), pp));

  // Snap-fit feed collar (dark ring) seated in the feed hole
  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.014, 12, 48), rubber);
  [-1, 1].forEach(s => { const c = collar.clone(); c.position.z = s * (T / 2 + 0.004); plate.add(c); });

  // Drainage pips on both faces of the chamber
  const pipGeo = new THREE.CylinderGeometry(0.011, 0.014, 0.022, 10);
  pipGeo.rotateX(Math.PI / 2);
  const spots = [];
  const step = 0.062;
  for (let x = -C + 0.05; x <= C - 0.05; x += step) {
    for (let y = -C + 0.05; y <= C - 0.05; y += step) {
      if (Math.abs(x) + Math.abs(y) > 2 * C - CH - 0.06) continue; // outside chamfer
      if (Math.hypot(x, y) < 0.22) continue;                         // around the boss
      spots.push([x, y]);
    }
  }
  const pips = new THREE.InstancedMesh(pipGeo, ppDark, spots.length * 2);
  const m = new THREE.Matrix4();
  spots.forEach(([x, y], i) => {
    m.makeTranslation(x, y, TC / 2 + 0.011); pips.setMatrixAt(i * 2, m);
    m.makeTranslation(x, y, -TC / 2 - 0.011); pips.setMatrixAt(i * 2 + 1, m);
  });
  plate.add(pips);

  // Side handles that ride on the press side bars
  const handle = roundedRect(new THREE.Shape(), -0.11, -0.065, 0.22, 0.13, 0.04);
  handle.holes.push(roundedRect(new THREE.Path(), -0.06, -0.022, 0.12, 0.044, 0.02));
  const handleGeo = extrude(handle, T * 0.8);
  [-1, 1].forEach(s => {
    const h = new THREE.Mesh(handleGeo, pp);
    h.position.set(s * (S / 2 + 0.07), S / 2 - 0.2, 0);
    plate.add(h);
  });

  plate.rotation.set(0.28, -0.6, 0);
  scene.add(plate);

  // ---- Interaction: drag to turn, arrow keys, gentle idle spin ----
  let vx = 0, vy = 0, dragging = false, lastX = 0, lastY = 0, idleSince = 0;
  const spin = reduceMotion ? 0 : 0.0035;

  canvas.addEventListener('pointerdown', e => {
    dragging = true; lastX = e.clientX; lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', e => {
    if (!dragging) return;
    const dx = e.clientX - lastX, dy = e.clientY - lastY;
    lastX = e.clientX; lastY = e.clientY;
    vy = dx * 0.008;
    vx = e.pointerType === 'touch' ? 0 : dy * 0.008;
    plate.rotation.y += vy;
    plate.rotation.x = THREE.MathUtils.clamp(plate.rotation.x + vx, -1.2, 1.2);
    request();
  });
  const end = () => { dragging = false; idleSince = performance.now(); };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('keydown', e => {
    const k = { ArrowLeft: [0, -0.15], ArrowRight: [0, 0.15], ArrowUp: [-0.15, 0], ArrowDown: [0.15, 0] }[e.key];
    if (!k) return;
    e.preventDefault();
    plate.rotation.x = THREE.MathUtils.clamp(plate.rotation.x + k[0], -1.2, 1.2);
    plate.rotation.y += k[1];
    idleSince = performance.now();
    request();
  });

  function resize() {
    const { width, height } = stage.getBoundingClientRect();
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    // Keep the whole plate in frame on narrow or short stages
    const base = width < 520 ? 5.4 : 4.6;
    camera.position.z = width / height < 1 ? base / (width / height) * 0.92 : base;
    camera.updateProjectionMatrix();
    request();
  }
  new ResizeObserver(resize).observe(stage);

  let visible = true, raf = 0;
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) request(); }).observe(stage);

  function request() { if (!raf) raf = requestAnimationFrame(frameLoop); }
  function frameLoop() {
    raf = 0;
    let moving = false;
    if (!dragging) {
      if (Math.abs(vy) > 0.0002 || Math.abs(vx) > 0.0002) {
        plate.rotation.y += vy; plate.rotation.x = THREE.MathUtils.clamp(plate.rotation.x + vx, -1.2, 1.2);
        vy *= 0.94; vx *= 0.94; moving = true;
      } else if (spin && performance.now() - idleSince > 2500) {
        plate.rotation.y += spin; moving = true;
      }
    }
    renderer.render(scene, camera);
    if (visible && (moving || dragging || spin)) request();
  }
  resize();
