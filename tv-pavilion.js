/* =====================================================================
   Pavilion TV
   A screen hangs on the marble wall of the last walkthrough frame and a
   hand swipes through the work. Everything is a pure function of one
   number, the scroll progress of the TV act (0..1), so scrubbing back
   replays it exactly and there is nothing to keep in sync.

   API (window.PavilionTV):
     setup({projects, open, host, image, caption})  once, before the timeline
     LEN                                            act length, in screen heights
     preload()                                      loads three.js + covers
     update(p)                                      p = act progress 0..1
   ===================================================================== */
(function () {
  'use strict';

  const THREE_URL = 'https://cdnjs.cloudflare.com/ajax/libs/three.js/0.170.0/three.module.min.js';

  /* ---------- 1. config ---------- */
  /* where the TV hangs, in pixels of pav-last.jpg (1280x720): the marble wall left of the first column */
  const IMG = { w: 1280, h: 720 };
  const WALL = { x: 462, y: 455, w: 236, yaw: -0.34 };
  /* scroll lengths, in screen heights */
  const T = { appear: 0.8, per: 0.7, swap: 0.5, exit: 0.55 };

  const ss = t => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
  const cl = (v, a, b) => Math.max(0, Math.min(1, (v - a) / (b - a)));
  const L = (a, b, t) => a + (b - a) * t;

  const TV = { LEN: 0, projects: [], failed: false };
  let THREE, R, scene, cam, canvas, host, img, cap, capName, capKind, capNum, capBtn, open;
  let tv, screen, glow, hand, tvLight, W = 0, H = 0, loading = null, want = 0, shownIdx = -1, panned = false;
  const tex = [];

  TV.setup = function (o) {
    TV.projects = o.projects; open = o.open; host = o.host; img = o.image; cap = o.caption;
    capName = cap.querySelector('h2'); capKind = cap.querySelector('small'); capNum = cap.querySelector('.tvnum'); capBtn = cap.querySelector('button');
    capBtn.addEventListener('click', () => { const k = cap.dataset.k; if (k) open(k); });
    TV.LEN = T.appear + TV.projects.length * T.per + T.exit;
  };

  TV.preload = function () {
    return loading || (loading = start().catch(e => { console.warn('tv', e); TV.failed = true; }));
  };

  async function start() {
    THREE = await import(THREE_URL);
    canvas = document.createElement('canvas'); canvas.id = 'tvc'; canvas.setAttribute('aria-hidden', 'true');
    host.appendChild(canvas);
    R = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, premultipliedAlpha: true, powerPreference: 'low-power' });
    R.setPixelRatio(Math.min(devicePixelRatio, 2));
    R.setClearColor(0x000000, 0);
    scene = new THREE.Scene();
    cam = new THREE.PerspectiveCamera(32, 1, 1, 20000);
    tv = createTV(); scene.add(tv);
    hand = createHand(); scene.add(hand);
    createLights();
    await loadCovers();
    TV.update(want);
  }

  /* ---------- 2. the TV: bezel, screen (crossfade shader), light spill ---------- */
  function createTV() {
    const g = new THREE.Group();
    const AR = 9 / 16;
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(1.035, AR + 0.035, 0.03),
      new THREE.MeshStandardMaterial({ color: 0x0b0a09, roughness: 0.35, metalness: 0.4 }));
    bezel.position.z = -0.016; g.add(bezel);

    screen = new THREE.Mesh(new THREE.PlaneGeometry(1, AR), new THREE.ShaderMaterial({
      transparent: true,
      uniforms: {
        tA: { value: null }, tB: { value: null }, aA: { value: 1 }, aB: { value: 1 },
        uMix: { value: 0 }, uPower: { value: 0 }, uAlpha: { value: 0 }, uAsp: { value: 16 / 9 }
      },
      vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader: `
        uniform sampler2D tA,tB;uniform float aA,aB,uMix,uPower,uAlpha,uAsp;varying vec2 vUv;
        vec2 cover(vec2 uv,float ta){vec2 s=uAsp>ta?vec2(1.,ta/uAsp):vec2(uAsp/ta,1.);return (uv-.5)*s+.5;}
        void main(){
          float m=uMix;
          /* the old cover slides out to the left, the new one follows the finger in from the right */
          vec3 A=texture2D(tA,cover(vUv+vec2(m*.18,0.),aA)).rgb;
          vec3 B=texture2D(tB,cover(vUv-vec2((1.-m)*.18,0.),aB)).rgb;
          vec3 c=mix(A,B,smoothstep(.15,.85,m));
          /* switching on: a bright line opens to the full picture, then settles */
          float open=smoothstep(.0,.55,uPower);
          float h=mix(.006,.5,open);
          float inside=1.-smoothstep(h-.004,h,abs(vUv.y-.5));
          float flash=smoothstep(0.,.12,uPower)*(1.-smoothstep(.2,.75,uPower));
          c=c*smoothstep(.25,1.,uPower)+vec3(1.,.96,.9)*flash*1.1;
          c*=inside;
          /* glass: a soft vignette and one diagonal sheen */
          vec2 d=vUv-.5;c*=1.-dot(d,d)*.55;
          c+=vec3(1.)*.05*smoothstep(.0,.6,1.-abs((vUv.x+vUv.y)-1.25)*3.)*uPower;
          gl_FragColor=vec4(c,uAlpha);
        }`
    }));
    screen.position.z = 0.001; g.add(screen);

    /* warm light falling on the marble around the screen */
    const gc = document.createElement('canvas'); gc.width = gc.height = 256;
    const x = gc.getContext('2d'), gr = x.createRadialGradient(128, 128, 0, 128, 128, 128);
    gr.addColorStop(0, 'rgba(255,236,210,.55)'); gr.addColorStop(.45, 'rgba(255,214,170,.18)'); gr.addColorStop(1, 'rgba(255,200,150,0)');
    x.fillStyle = gr; x.fillRect(0, 0, 256, 256);
    glow = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 1.7), new THREE.MeshBasicMaterial({
      map: new THREE.CanvasTexture(gc), transparent: true, depthWrite: false, opacity: 0,
      /* add light to the photo without writing alpha, so the page behind is never dimmed */
      blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor
    }));
    glow.position.z = -0.05; g.add(glow);
    g.rotation.y = WALL.yaw;
    return g;
  }

  /* ---------- 3. the hand: a plain clay hand, index finger out; origin is the fingertip ---------- */
  function createHand() {
    const g = new THREE.Group();
    const clay = new THREE.MeshStandardMaterial({ color: 0xf1e4d2, roughness: 0.55, metalness: 0 });
    const cap = (r, len, x, y, z, rx = 0, rz = 0) => {
      const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 8, 20), clay);
      m.position.set(x, y, z); m.rotation.set(rx, 0, rz); g.add(m); return m;
    };
    cap(0.1, 0.3, 0, -0.25, 0);                     /* index, tip */
    cap(0.115, 0.38, 0.01, -0.68, 0);               /* index, base */
    const palm = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 24), clay);
    palm.scale.set(0.52, 0.62, 0.24); palm.position.set(0.3, -1.42, -0.02); g.add(palm);
    cap(0.105, 0.16, 0.27, -0.96, -0.1, -1.25);      /* middle, curled */
    cap(0.1, 0.15, 0.5, -1.0, -0.1, -1.3);           /* ring, curled */
    cap(0.09, 0.13, 0.7, -1.08, -0.1, -1.35);        /* little, curled */
    cap(0.11, 0.34, -0.2, -1.36, 0.06, -0.3, 0.75);  /* thumb */
    cap(0.34, 3.2, 0.36, -3.55, -0.06);              /* forearm, runs off screen */
    return g;
  }

  function createLights() {
    scene.add(new THREE.HemisphereLight(0xfff0de, 0x6a4c33, 1.6));
    const key = new THREE.DirectionalLight(0xffd7a8, 2.2); key.position.set(-1, 1.2, 1.5); scene.add(key);
    tvLight = new THREE.PointLight(0xf4f1ff, 0, 0, 0); scene.add(tvLight); /* the screen lights the hand */
  }

  async function loadCovers() {
    const ld = new THREE.TextureLoader();
    await Promise.all(TV.projects.map((p, i) => new Promise(res => ld.load(p.img, t => {
      t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; t.userData.asp = t.image.width / t.image.height; tex[i] = t; res();
    }, undefined, res))));
  }

  /* ---------- 4. layout: pixel units, (0,0) at the screen centre ---------- */
  function resize() {
    const w = host.clientWidth, h = host.clientHeight;
    if (w === W && h === H) return; W = w; H = h;
    R.setSize(W, H, false);
    cam.aspect = W / H; cam.position.set(0, 0, H / 2 / Math.tan(cam.fov * Math.PI / 360)); cam.lookAt(0, 0, 0);
    cam.updateProjectionMatrix();
  }
  /* object-fit:cover with a horizontal object-position, as the <img> draws it */
  function coverMap(posX) {
    const s = Math.max(W / IMG.w, H / IMG.h), dw = IMG.w * s, dh = IMG.h * s;
    return { s, ox: (W - dw) * posX, oy: (H - dh) * 0.5 };
  }
  /* the pan that brings the wall to the middle on a narrow screen (and nudges it on a wide one) */
  function panTarget() {
    const s = Math.max(W / IMG.w, H / IMG.h), dw = IMG.w * s;
    if (dw - W < 1) return 0.5;
    return Math.max(0, Math.min(1, (W * 0.5 - WALL.x * s) / (W - dw)));
  }

  /* ---------- 5. the act: appear, swipe through the covers, switch off ---------- */
  TV.update = function (p) {
    want = p;
    const on = p > 0 && p < 1;
    if (!on) { hide(); return; }
    if (!R || TV.failed) return;
    resize();
    const n = TV.projects.length, u = p * TV.LEN, endU = T.appear + n * T.per;
    const a = ss(cl(u, 0, T.appear)), x = ss(cl(u, endU, TV.LEN));

    /* which cover, and how far through a swap: swaps sit on the boundaries between projects */
    const q = (u - T.appear) / T.per, half = T.swap / T.per / 2, k = Math.round(q), d = q - k;
    let from, to, m;
    if (k >= 1 && k <= n - 1 && Math.abs(d) < half) { from = k - 1; to = k; m = (d + half) / (2 * half); }
    else { from = to = Math.max(0, Math.min(n - 1, Math.floor(q))); m = 0; }
    const texMix = ss(cl(m, 0.35, 0.8));

    /* camera pan in the photograph, so the wall is in view on a phone */
    const pan = L(0.5, panTarget(), ss(a * (1 - x)));
    img.style.objectPosition = (pan * 100).toFixed(2) + '% 50%'; panned = true;
    const C = coverMap(pan), sx = C.ox + WALL.x * C.s, sy = C.oy + WALL.y * C.s, sw = WALL.w * C.s;

    /* TV: fade + slight scale in, power on, power off at the end */
    tv.position.set(sx - W / 2, H / 2 - sy, 0);
    const sc = sw * L(0.92, 1, a) * (1 - 0.03 * x);
    tv.scale.set(sc, sc, sc);
    const power = cl(a, 0.3, 1) * (1 - cl(x, 0, 0.6));
    const alpha = cl(a, 0, 0.35) * (1 - cl(x, 0.45, 1));
    const U = screen.material.uniforms;
    U.tA.value = tex[from] || tex[0]; U.tB.value = tex[to] || tex[0];
    U.aA.value = U.tA.value ? U.tA.value.userData.asp : 1; U.aB.value = U.tB.value ? U.tB.value.userData.asp : 1;
    U.uMix.value = from === to ? 0 : texMix; U.uPower.value = power; U.uAlpha.value = alpha;
    tv.children[0].material.transparent = true; tv.children[0].material.opacity = alpha;
    glow.material.opacity = power * 0.9;
    const tvW = new THREE.Vector3(); tv.localToWorld(tvW.set(0, 0, 0.25)); tvLight.position.copy(tvW); tvLight.intensity = power * 1.6;

    /* hand: rises in beside the screen, swipes across it at every change, drops away at the end */
    const AR = 9 / 16, rest = [0.64, -AR * 0.78, 0.9], touchR = [0.34, -0.04, 0.03], touchL = [-0.3, -0.02, 0.03];
    let P;
    if (from === to) P = rest;
    else if (m < 0.35) P = lerp3(rest, touchR, ss(m / 0.35));
    else if (m < 0.8) P = lerp3(touchR, touchL, ss((m - 0.35) / 0.45));
    else P = lerp3(touchL, rest, ss((m - 0.8) / 0.2));
    const tip = tv.localToWorld(new THREE.Vector3(...P));
    const drop = (1 - cl(a, 0.35, 1)) + x;
    tip.y -= ss(Math.min(1, drop)) * H * 0.75;
    hand.position.copy(tip);
    hand.scale.setScalar(sw * 0.3);
    hand.rotation.set(-0.25, 0.2, from === to ? 0.42 : L(0.42, 0.62, Math.sin(m * Math.PI)));
    hand.visible = drop < 1;

    canvas.style.opacity = '1';
    R.render(scene, cam);

    /* caption: project name, count, a way in */
    const idx = m > 0.5 ? to : from;
    if (idx !== shownIdx) {
      shownIdx = idx; const pr = TV.projects[idx];
      capName.textContent = pr.name; capKind.textContent = pr.kind;
      capNum.textContent = String(idx + 1).padStart(2, '0') + ' / ' + String(n).padStart(2, '0');
      cap.dataset.k = pr.key; capBtn.setAttribute('aria-label', 'Open ' + pr.name);
    }
    const capA = cl(a, 0.6, 1) * (1 - cl(x, 0, 0.4)) * (from === to ? 1 : 1 - Math.sin(m * Math.PI) * 0.85);
    cap.style.opacity = capA.toFixed(3);
    cap.style.visibility = capA > 0.02 ? 'visible' : 'hidden';
    cap.classList.toggle('live', capA > 0.5);
  };

  function lerp3(A, B, t) { return [L(A[0], B[0], t), L(A[1], B[1], t), L(A[2], B[2], t)]; }
  function hide() {
    if (canvas) canvas.style.opacity = '0';
    if (cap) { cap.style.opacity = '0'; cap.style.visibility = 'hidden'; cap.classList.remove('live'); }
    if (panned && img) { img.style.objectPosition = ''; panned = false; }
  }

  window.PavilionTV = TV;
})();
