/* Pavilion depth: a light Three.js layer over the walkthrough.
   The scrubbed video becomes a texture on a far plane; warm dust hangs at several depths between it and the camera.
   One damped pointer target (from the page) is split across camera translation, a smaller look-at shift and a tiny plane turn,
   so near motes slide more than the far room: parallax that reads as depth, never as a distorted frame.
   The video is only read after it seeks, so the scroll keeps sole control of the frame. */
import * as THREE from 'https://cdnjs.cloudflare.com/ajax/libs/three.js/0.170.0/three.module.min.js';

const D = 4, FOV = 30;                    // camera distance to the video plane, vertical field of view
const CAM = { x: .05, y: .03 };           // camera travel at full strength (about 2% of the frame height)
const AIM = { x: .012, y: .008 };         // the look-at travels less than the camera, so it reads as a small orbit
const TURN = .008;                        // radians the plane turns with the pointer
const MARGIN = .06;                       // extra plane size at full strength, so the edges never show

export function mount(host, video) {
  const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const cv = renderer.domElement;
  cv.setAttribute('aria-hidden', 'true');
  cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;opacity:0;pointer-events:none';
  host.appendChild(cv);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b0b0d);
  const camera = new THREE.PerspectiveCamera(FOV, 1, .1, 50);
  camera.position.set(0, 0, D);

  /* the room: the video frame the scroll chose */
  const tex = new THREE.VideoTexture(video);  // VideoTexture sizes from videoWidth; a plain Texture reads 0×0 from a video
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter; tex.magFilter = THREE.LinearFilter; tex.generateMipmaps = false;
  const fresh = () => { if (video.readyState >= 2) tex.needsUpdate = true; };
  video.addEventListener('seeked', fresh); video.addEventListener('loadeddata', fresh); fresh();
  /* the grade: cool shadows, warm highlights, a touch of contrast, and lens fringing that grows toward the edges.
     every term scales with k, so at rest the picture matches the page's own video exactly */
  const grade = new THREE.ShaderMaterial({
    uniforms: { map: { value: tex }, k: { value: 0 } },
    vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: `uniform sampler2D map;uniform float k;varying vec2 vUv;
      void main(){
        vec2 c=vUv-.5;float r2=dot(c,c);float ca=.012*k*r2;
        vec3 col=vec3(texture2D(map,vUv+c*ca).r,texture2D(map,vUv).g,texture2D(map,vUv-c*ca).b);
        float l=dot(col,vec3(.2126,.7152,.0722));
        vec3 g=col;
        g=mix(g,g*vec3(.93,.98,1.07),(1.-smoothstep(0.,.3,l))*.6);
        g=mix(g,g*vec3(1.05,1.,.92),smoothstep(.3,1.,l)*.5);
        g=max((g-.18)*1.1+.18,0.);
        gl_FragColor=vec4(mix(col,g,k),1.);
        #include <colorspace_fragment>
      }`,
    toneMapped: false
  });
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), grade);
  scene.add(plane);

  /* the air: brass-lit dust, more of it far away, a few motes close to the lens */
  const N = 360, pos = new Float32Array(N * 3), seed = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const z = .5 + Math.pow(Math.random(), 1.6) * 2.9;          // 0.5..3.4, biased toward the room
    const half = Math.tan(THREE.MathUtils.degToRad(FOV / 2)) * (D - z);
    pos[i * 3] = (Math.random() * 2 - 1) * half * 1.9;
    pos[i * 3 + 1] = (Math.random() * 2 - 1) * half * 1.1;
    pos[i * 3 + 2] = z; seed[i] = Math.random() * 100;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const base = pos.slice();
  const sprite = (() => {
    const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
    const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    r.addColorStop(0, 'rgba(255,236,205,1)'); r.addColorStop(.35, 'rgba(232,194,138,.55)'); r.addColorStop(1, 'rgba(232,194,138,0)');
    g.fillStyle = r; g.fillRect(0, 0, 64, 64);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  })();
  const dustMat = new THREE.PointsMaterial({ size: .022, map: sprite, transparent: true, opacity: 0, depthWrite: false,
    blending: THREE.AdditiveBlending, sizeAttenuation: true, color: 0xe8c28a });
  const dust = new THREE.Points(geo, dustMat);
  scene.add(dust);

  let k = 0, px = 0, py = 0, raf = 0, last = 0, t0 = performance.now(), va = 16 / 9;

  function fit() {
    const w = host.clientWidth || innerWidth, h = host.clientHeight || innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.updateProjectionMatrix();
    if (video.videoWidth) va = video.videoWidth / video.videoHeight;
  }
  /* cover the view exactly at rest (so the hand-over from the page's video is invisible), a little more as the look grows */
  function sizePlane() {
    const vh = 2 * D * Math.tan(THREE.MathUtils.degToRad(FOV / 2)), vw = vh * camera.aspect;
    const s = 1 + MARGIN * k;
    if (vw / vh > va) plane.scale.set(vw * s, vw / va * s, 1); else plane.scale.set(vh * va * s, vh * s, 1);
  }

  function frame(now) {
    raf = 0;
    const dt = last ? Math.min((now - last) / 1000, 1 / 20) : 1 / 60; last = now;
    const t = (now - t0) / 1000;
    sizePlane();
    /* steadicam float: a slow breath on top of the pointer, too small to notice as movement */
    const bx = Math.sin(t * .47) * .006 + Math.sin(t * 1.13) * .0015, by = Math.sin(t * .31 + 1.3) * .004;
    camera.position.set((px * CAM.x + bx) * k, (-py * CAM.y + by) * k, D);
    camera.lookAt(px * AIM.x * k, -py * AIM.y * k, 0);
    camera.rotateZ(Math.sin(t * .23) * .0016 * k);
    grade.uniforms.k.value = k;
    plane.rotation.y = px * TURN * k;
    /* slow drift: up through the light, a faint sideways sway, wrapping at the top */
    const p = geo.attributes.position.array;
    for (let i = 0; i < N; i++) {
      const j = i * 3, s = seed[i];
      base[j + 1] += dt * (.018 + (s % 1) * .02);
      const half = Math.tan(THREE.MathUtils.degToRad(FOV / 2)) * (D - base[j + 2]) * 1.15;
      if (base[j + 1] > half) base[j + 1] = -half;
      p[j] = base[j] + Math.sin(t * .23 + s) * .03;
      p[j + 1] = base[j + 1];
    }
    geo.attributes.position.needsUpdate = true;
    dustMat.opacity = .5 * k;
    renderer.render(scene, camera);
    if (k > .0005) raf = requestAnimationFrame(frame); else last = 0;
  }

  addEventListener('resize', fit); fit();

  return {
    /* k: strength 0..1 from the walk; x, y: the page's damped pointer, -1..1 */
    update(nk, x, y) {
      k = nk; px = x; py = y;
      cv.style.opacity = k > .0005 ? '1' : '0';
      if (k > .0005 && !raf) raf = requestAnimationFrame(frame);
    },
    resize: fit
  };
}
