import { useEffect, useRef } from "react";
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

/** 5-row voxel bitmaps for T, A, P. Chunky blocks, like a 64-bit-era title card. */
const GLYPHS: Record<string, string[]> = {
  T: ["#####", "..#..", "..#..", "..#..", "..#.."],
  A: [".###.", "#...#", "#####", "#...#", "#...#"],
  P: ["####.", "#...#", "####.", "#....", "#...."],
};
const COLORS = ["#ff2d6f", "#2fd8ff", "#ffc21a"];
const EDGES = ["#ffb3cc", "#c9f6ff", "#fff0a8"];

const ease = (t: number) => 1 - Math.pow(1 - Math.min(Math.max(t, 0), 1), 3);
const back = (t: number) => {
  t = Math.min(Math.max(t, 0), 1);
  const c = 1.9;
  return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2);
};

/**
 * The spinning low-poly TAP logo. Rendered at half resolution and upscaled, which gives the soft,
 * slightly blurry look of 64-bit consoles. Calls `onLanded` once the spin has settled.
 */
export function Logo3D({ onLanded, sound }: { onLanded(): void; sound: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  // Sound can be switched on mid-animation, so read it live rather than from the first render.
  const soundRef = useRef(sound);
  soundRef.current = sound;

  useEffect(() => {
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true });
    renderer.setPixelRatio(0.5);
    renderer.setSize(el.clientWidth, el.clientHeight);
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, el.clientWidth / el.clientHeight, 0.1, 200);
    camera.position.set(0, -1.6, 40);

    scene.add(new THREE.HemisphereLight(0xffffff, 0x3a2a6a, 1.4));
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(6, 10, 12);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0xff7fd0, 1.2);
    rim.position.set(-10, -4, -8);
    scene.add(rim);

    const cube = new RoundedBoxGeometry(0.92, 0.92, 0.92, 1, 0.12);
    // neon voxel look: every block carries a bright wireframe edge
    const edgeGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(0.95, 0.95, 0.95));
    const logo = new THREE.Group();
    const letters: THREE.Group[] = [];
    const word = "TAP";
    const letterW = 5, gap = 1.4;
    const total = word.length * letterW + (word.length - 1) * gap;

    [...word].forEach((ch, li) => {
      const g = new THREE.Group();
      const mat = new THREE.MeshPhongMaterial({
        color: COLORS[li], emissive: new THREE.Color(COLORS[li]).multiplyScalar(0.45), flatShading: true, shininess: 80, specular: 0x888888,
      });
      const edgeMat = new THREE.LineBasicMaterial({ color: EDGES[li], transparent: true, opacity: 0.85 });
      const side = new THREE.MeshPhongMaterial({ color: new THREE.Color(COLORS[li]).multiplyScalar(0.55), flatShading: true });
      GLYPHS[ch].forEach((row, y) =>
        [...row].forEach((c, x) => {
          if (c !== "#") return;
          for (let z = 0; z < 2; z++) {
            const m = new THREE.Mesh(cube, z === 0 ? mat : side);
            m.position.set(x - (letterW - 1) / 2, 2 - y, -z * 0.92);
            if (z === 0) m.add(new THREE.LineSegments(edgeGeo, edgeMat));
            g.add(m);
          }
        }),
      );
      g.position.x = -total / 2 + li * (letterW + gap) + letterW / 2;
      logo.add(g);
      letters.push(g);
    });
    scene.add(logo);

    // sparkle stars
    const starGeo = new THREE.BufferGeometry();
    const pts: number[] = [];
    for (let i = 0; i < 260; i++) pts.push((Math.random() - 0.5) * 120, (Math.random() - 0.5) * 70, -20 - Math.random() * 60);
    starGeo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    const stars = new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0xffffff, size: 0.35 }));
    scene.add(stars);

    const landed = new Set<number>();
    let chimed = false, done = false, raf = 0;
    const t0 = performance.now();

    const frame = () => {
      const t = (performance.now() - t0) / 1000;

      letters.forEach((g, i) => {
        const start = 0.15 + i * 0.28;
        const p = (t - start) / 0.55;
        g.position.y = 18 * (1 - back(p));
        g.rotation.x = (1 - ease(p)) * Math.PI * 2.5;
        g.visible = p > 0;
        if (p >= 1 && !landed.has(i)) {
          landed.add(i);
        }
      });

      // spin: two full turns that ease into a front-facing stop
      const sp = ease((t - 1.15) / 2.0);
      logo.rotation.y = (1 - sp) * Math.PI * -4;
      logo.rotation.x = Math.sin(t * 1.6) * 0.06 * sp;
      logo.position.y = Math.sin(t * 2.2) * 0.25 * sp;
      // narrow screens pull the camera back so the whole word fits
      const fit = Math.max(1, 1.2 / camera.aspect);
      camera.position.z = (40 - 10 * ease((t - 0.8) / 2.4)) * fit;
      camera.position.y = camera.aspect < 0.8 ? 3.2 : -1.6;

      // landing squash
      const sq = t > 3.15 ? Math.sin(Math.min((t - 3.15) / 0.35, 1) * Math.PI) * 0.08 : 0;
      logo.scale.set(1 + sq, 1 - sq, 1 + sq);

      stars.rotation.z = t * 0.02;

      if (!chimed && t > 2.55) {
        chimed = true;
      }
      if (!done && t > 3.6) {
        done = true;
        onLanded();
      }
      renderer.render(scene, camera);
      raf = requestAnimationFrame(frame);
    };
    frame();

    const onResize = () => {
      renderer.setSize(el.clientWidth, el.clientHeight);
      camera.aspect = el.clientWidth / el.clientHeight;
      camera.updateProjectionMatrix();
    };
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      renderer.dispose();
      el.removeChild(renderer.domElement);
    };
  }, []);

  return <div ref={host} className="logo3d" />;
}
