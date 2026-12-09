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
  /* RGBELoader imports 'three' by name: the import map in index.html points it at THREE_URL, so both share one copy */
  const RGBE_URL = 'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/loaders/RGBELoader.js';
  const HDRI_URL = 'https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/1k/studio_small_09_1k.hdr';

  /* ---------- 1. config ---------- */
  /* where the TV hangs, in pixels of pav-last.jpg (1280x720): the marble wall left of the first column */
  const IMG = { w: 1280, h: 720 };
  /* the photograph's own camera. Its verticals are straight (shift lens), so the principal point sits on the
     horizon, where the wall's top and bottom lines meet (vanishing point at x -700, y 559). f gives a 24mm view. */
  const PHOTO = { f: 849, cx: 640, cy: 559 };
  /* the wall turns away to the left at about 32 degrees; the TV hangs at eye level a little left of its middle */
  const WALL = { x: 452, y: 448, w: 252, yaw: -0.56 };
  const COVER = { w: 1024, h: 576 }; /* each cover is composed onto a 16:9 frame this size, never cropped */
  /* scroll lengths, in screen heights */
  const T = { appear: 0.8, per: 0.7, swap: 0.5, exit: 0.55 };

  const ss = t => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
  const outCubic = t => 1 - Math.pow(1 - t, 3), outQuart = t => 1 - Math.pow(1 - t, 4);
  const cl = (v, a, b) => Math.max(0, Math.min(1, (v - a) / (b - a)));
  const L = (a, b, t) => a + (b - a) * t;

  const TV = { LEN: 0, projects: [], failed: false };
  let THREE, R, scene, cam, canvas, host, img, cap, capName, capKind, capNum, capBtn, open;
  let tv, screen, glow, halo, shadow, hand, tvLight, U, R2, hScene, hCanvas, wash, W = 0, H = 0, loading = null, want = 0, shownIdx = -1, panned = false;
  const tex = [];
  let WARM, WHITE, tint;

  TV.setup = function (o) {
    TV.projects = o.projects; open = o.open; host = o.host; img = o.image; cap = o.caption; wash = o.wash;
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
    R.setPixelRatio(Math.min(devicePixelRatio, 2));          /* sharp on retina, never 3x the pixels on phones */
    R.setClearColor(0x000000, 0);
    R.outputColorSpace = THREE.SRGBColorSpace;
    R.toneMapping = THREE.ACESFilmicToneMapping; R.toneMappingExposure = 1.0;
    scene = new THREE.Scene();
    cam = new THREE.PerspectiveCamera(40, 1, 1, 50000);
    WARM = new THREE.Color(0xffd9ae); WHITE = new THREE.Color(0xffffff); tint = new THREE.Color();
    tv = createTV(); scene.add(tv);
    createLights();
    /* the hand is in the foreground, so a real lens would not hold it in focus: it gets its own canvas,
       drawn at a third of the resolution and softened with a CSS blur, a few pixels nearer than the TV */
    hCanvas = document.createElement('canvas'); hCanvas.id = 'tvh'; hCanvas.setAttribute('aria-hidden', 'true');
    host.appendChild(hCanvas);
    R2 = new THREE.WebGLRenderer({ canvas: hCanvas, antialias: false, alpha: true, premultipliedAlpha: true, powerPreference: 'low-power' });
    R2.setPixelRatio(Math.min(devicePixelRatio, 2) * 0.35); R2.setClearColor(0x000000, 0);
    R2.toneMapping = THREE.ACESFilmicToneMapping; R2.outputColorSpace = THREE.SRGBColorSpace;
    hScene = new THREE.Scene(); hand = createHand(); hScene.add(hand); createHandLights();
    await Promise.all([loadCovers(), loadEnvironment()]);
    TV.update(want);
  }

  /* ---------- 2. the TV: bezel, screen (crossfade shader), light spill ---------- */
  function createTV() {
    const g = new THREE.Group();
    const AR = 9 / 16;
    /* a slim black frame with real depth, so its edge catches the light as the wall turns */
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(1.03, AR + 0.03, 0.045),
      new THREE.MeshStandardMaterial({ color: 0x0b0b0c, roughness: 0.32, metalness: 0.55, envMapIntensity: 1.1, transparent: true }));
    bezel.position.z = -0.023; g.add(bezel);

    /* the screen: black glass that reflects the room, and a picture that gives off its own light.
       emissiveMap carries cover A, tB cover B; the shader adds the crossfade and the switch-on line.
       toneMapped:false keeps the covers' colours exact instead of passing them through ACES. */
    const blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1); blank.needsUpdate = true;
    U = { tB: { value: blank }, uMix: { value: 0 }, uPower: { value: 0 } };
    /* MeshPhysicalMaterial for the clearcoat: a second, sharper reflection layer, like the glass over a panel */
    const mat = new THREE.MeshPhysicalMaterial({
      color: 0x030303, roughness: 0.15, metalness: 0, envMapIntensity: 0.55,
      clearcoat: 0.3, clearcoatRoughness: 0.1,
      emissive: 0xffffff, emissiveMap: blank, emissiveIntensity: 1, toneMapped: false, transparent: true
    });
    mat.onBeforeCompile = sh => {
      Object.assign(sh.uniforms, U);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D tB;uniform float uMix,uPower;')
        .replace('#include <emissivemap_fragment>', `
          #ifdef USE_EMISSIVEMAP
            vec2 tvUv = vEmissiveMapUv; float m = uMix;
            /* the old cover slides out to the left, the new one follows the finger in from the right */
            vec2 uA = tvUv + vec2(m * .18, 0.), uB = tvUv - vec2((1. - m) * .18, 0.);
            vec3 eA = texture2D(emissiveMap, uA).rgb * step(uA.x, 1.);
            vec3 eB = texture2D(tB, uB).rgb * step(0., uB.x);
            vec3 e = mix(eA, eB, smoothstep(.15, .85, m));
            /* switching on: a bright line opens to the full picture, then settles */
            float open = smoothstep(0., .55, uPower), h = mix(.006, .5, open);
            float inside = 1. - smoothstep(h - .004, h, abs(tvUv.y - .5));
            float flash = smoothstep(0., .12, uPower) * (1. - smoothstep(.2, .75, uPower));
            e = (e * smoothstep(.25, 1., uPower) + vec3(1., .96, .9) * flash * 1.1) * inside;
            e = e * vec3(1., .975, .94) * .96 + .012 * uPower;   /* graded to the warm room, blacks lifted a touch */
            totalEmissiveRadiance *= e;
          #endif`);
    };
    screen = new THREE.Mesh(new THREE.PlaneGeometry(1, AR), mat);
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

    /* bloom, done in the scene instead of a post pass: a soft additive halo just over the screen, tinted
       with the colour of the cover on it. A real bloom pass would need an opaque canvas (it would hide the
       photo behind) and a full-screen blur every frame on phones. */
    const hc = document.createElement('canvas'); hc.width = 512; hc.height = 320;
    const hx = hc.getContext('2d'), canBlurH = 'filter' in CanvasRenderingContext2D.prototype;
    if (canBlurH) hx.filter = 'blur(22px)';
    hx.fillStyle = 'rgba(255,255,255,.9)'; hx.fillRect(66, 52, 380, 216);
    if (!canBlurH) { const t = document.createElement('canvas'); t.width = 32; t.height = 20; t.getContext('2d').drawImage(hc, 0, 0, 32, 20); hx.clearRect(0, 0, 512, 320); hx.drawImage(t, 0, 0, 512, 320); }
    halo = new THREE.Mesh(new THREE.PlaneGeometry(1.36, 0.85), new THREE.MeshBasicMaterial({
      map: new THREE.CanvasTexture(hc), transparent: true, depthWrite: false, opacity: 0, toneMapped: false,
      blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor
    }));
    halo.position.z = 0.004; halo.renderOrder = 2; g.add(halo);

    /* the shadow it casts on the marble: the cove light is above, so it falls just below the frame */
    const sc = document.createElement('canvas'); sc.width = 512; sc.height = 320;
    const y = sc.getContext('2d'), canBlur = 'filter' in CanvasRenderingContext2D.prototype; if (canBlur) y.filter = 'blur(18px)';
    y.fillStyle = 'rgba(0,0,0,.85)'; y.fillRect(70, 62, 372, 210);
    if (!canBlur) { /* no canvas blur (older Safari): soften by down- and up-sampling */
      const t = document.createElement('canvas'); t.width = 32; t.height = 20; const tx = t.getContext('2d');
      tx.drawImage(sc, 0, 0, 32, 20); y.clearRect(0, 0, 512, 320); y.imageSmoothingQuality = 'high'; y.drawImage(t, 0, 0, 512, 320);
    }
    shadow = new THREE.Mesh(new THREE.PlaneGeometry(1.42, 0.89), new THREE.MeshBasicMaterial({
      map: new THREE.CanvasTexture(sc), transparent: true, depthWrite: false, opacity: 0, color: 0x000000
    }));
    shadow.position.set(0.012, -0.035, -0.047); g.add(shadow);
    g.rotation.y = WALL.yaw;
    return g;
  }

  /* ---------- 3. the hand: a plain clay hand, index finger out; origin is the fingertip ---------- */
  function createHand() {
    const g = new THREE.Group();
    /* between the camera and a bright screen in a dark room the hand is mostly shadow, with light on its edges */
    const clay = new THREE.MeshStandardMaterial({ color: 0xb59478, roughness: 0.6, metalness: 0 });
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
    scene.add(new THREE.HemisphereLight(0xfff0de, 0x6a4c33, 0.7));
    const key = new THREE.DirectionalLight(0xffc98f, 1.6); key.position.set(-1, 1.2, 1.5); scene.add(key);
  }
  function createHandLights() {
    hScene.add(new THREE.HemisphereLight(0xffe2c0, 0x2a1d13, 0.85));
    tvLight = new THREE.PointLight(0xf4f1ff, 0, 0, 0); hScene.add(tvLight);   /* the screen lights the hand from behind */
    const rim = new THREE.DirectionalLight(0xffcf98, 0.9); rim.position.set(-1, 0.6, -0.4); hScene.add(rim); /* the cove light */
  }

  /* covers: composed onto a 16:9 frame (picture whole, sides filled with a dark blur of itself),
     then mipmapped, trilinear and with the GPU's highest anisotropy so the angled screen stays sharp */
  async function loadCovers() {
    const maxAniso = R.capabilities.getMaxAnisotropy();
    await Promise.all(TV.projects.map((p, i) => new Promise(res => {
      const im = new Image(); im.decoding = 'async';
      im.onload = () => {
        const t = new THREE.CanvasTexture(compose(im));
        t.colorSpace = THREE.SRGBColorSpace;
        t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
        t.anisotropy = maxAniso; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
        t.userData.avg = avgColour(im);
        R.initTexture(t); tex[i] = t; res();          /* upload now, not on the first swap */
      };
      im.onerror = res; im.src = p.img;
    })));
  }
  function avgColour(im) {
    const c = document.createElement('canvas'); c.width = c.height = 1; const x = c.getContext('2d');
    x.drawImage(im, 0, 0, 1, 1); const d = x.getImageData(0, 0, 1, 1).data;
    return new THREE.Color().setRGB(d[0] / 255, d[1] / 255, d[2] / 255, THREE.SRGBColorSpace);
  }
  function compose(im) {
    const c = document.createElement('canvas'); c.width = COVER.w; c.height = COVER.h;
    const x = c.getContext('2d'), iw = im.naturalWidth, ih = im.naturalHeight;
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    const t = document.createElement('canvas'); t.width = 48; t.height = 27; t.getContext('2d').drawImage(im, 0, 0, 48, 27);
    x.drawImage(t, -40, -24, COVER.w + 80, COVER.h + 48);               /* blurred fill */
    x.fillStyle = 'rgba(8,8,10,.55)'; x.fillRect(0, 0, COVER.w, COVER.h);
    const s = Math.min(COVER.w / iw, COVER.h / ih), w = iw * s, h = ih * s;
    x.drawImage(im, (COVER.w - w) / 2, (COVER.h - h) / 2, w, h);        /* the cover itself, whole */
    return c;
  }

  /* image based lighting: a small studio HDRI, prefiltered by PMREM into the roughness levels the materials read.
     If it cannot load, a warm room built in the scene stands in, so nothing turns black. */
  async function loadEnvironment() {
    const pm = new THREE.PMREMGenerator(R);
    try {
      const { RGBELoader } = await import(RGBE_URL);
      const hdr = await new RGBELoader().loadAsync(HDRI_URL);
      hdr.mapping = THREE.EquirectangularReflectionMapping;
      scene.environment = pm.fromEquirectangular(hdr).texture; hdr.dispose();
    } catch (e) {
      console.warn('tv hdri, using the built-in room', e);
      const es = new THREE.Scene(), box = (w, h, c, x, y, z, ry = 0) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: c, side: THREE.DoubleSide })); m.position.set(x, y, z); m.rotation.y = ry; es.add(m); };
      es.add(new THREE.Mesh(new THREE.BoxGeometry(20, 12, 20), new THREE.MeshBasicMaterial({ color: 0x40342a, side: THREE.BackSide })));
      box(8, 4, 0xfff1de, 0, 4, -9.5); box(6, 3, 0xffe1bd, 9.5, 2, 0, -Math.PI / 2); box(20, 1, 0xffb766, 0, -0.5, 9.5, Math.PI);
      scene.environment = pm.fromScene(es, 0.04).texture;
    }
    /* the studio is neutral and bright; the pavilion is amber at night: keep it a reflection, not a light source */
    scene.environmentIntensity = 0.6;
    scene.environmentRotation.set(0, 2.2, 0);
    pm.dispose();
  }

  /* ---------- 4. layout: pixel units, (0,0) at the screen centre ---------- */
  function resize() {
    const w = host.clientWidth, h = host.clientHeight;
    if (w === W && h === H) return; W = w; H = h;
    R.setSize(W, H, false); R2.setSize(W, H, false);
  }
  /* put the 3D camera where the photograph's camera was: same focal length (in screen pixels) and the same
     principal point, through a view offset. A point on the z=0 plane then lands 1:1 in screen pixels, measured
     from the photo's principal point, and the TV's edges converge exactly like the wall's. */
  function matchPhotoCamera(C) {
    const px = C.ox + PHOTO.cx * C.s, py = C.oy + PHOTO.cy * C.s, D = PHOTO.f * C.s;
    const FW = 2 * Math.max(px, W - px), FH = 2 * Math.max(py, H - py);
    cam.fov = 2 * Math.atan(FH / 2 / D) * 180 / Math.PI; cam.aspect = FW / FH;
    cam.position.set(0, 0, D); cam.lookAt(0, 0, 0); cam.near = D * 0.05; cam.far = D * 20;
    cam.setViewOffset(FW, FH, FW / 2 - px, FH / 2 - py, W, H);
    return { px, py };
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
    const t = cl(u, 0, T.appear), a = ss(t), x = ss(cl(u, endU, TV.LEN));

    /* which cover, and how far through a swap: swaps sit on the boundaries between projects */
    const q = (u - T.appear) / T.per, half = T.swap / T.per / 2, k = Math.round(q), d = q - k;
    let from, to, m;
    if (k >= 1 && k <= n - 1 && Math.abs(d) < half) { from = k - 1; to = k; m = (d + half) / (2 * half); }
    else { from = to = Math.max(0, Math.min(n - 1, Math.floor(q))); m = 0; }
    const texMix = ss(cl(m, 0.35, 0.8));

    /* camera pan in the photograph, so the wall is in view on a phone */
    const pan = L(0.5, panTarget(), ss(a * (1 - x)));
    img.style.objectPosition = (pan * 100).toFixed(2) + '% 50%'; panned = true;
    const C = coverMap(pan), P0 = matchPhotoCamera(C);
    const sx = C.ox + WALL.x * C.s, sy = C.oy + WALL.y * C.s, sw = WALL.w * C.s;

    /* TV entrance: it fades in fast and eases out, grows the last 3.5% while settling 0.6% of its width up,
       and only switches on once it is fully there. The exit runs the other way: picture off, then the frame. */
    const fade = outCubic(cl(t, 0, 0.5)), grow = outQuart(cl(t, 0, 0.75));
    tv.position.set(sx - P0.px, P0.py - sy - (1 - grow) * sw * 0.006, 0);
    const sc = sw * L(0.965, 1, grow) * (1 - 0.02 * x);
    tv.scale.set(sc, sc, sc);
    const power = ss(cl(t, 0.4, 1)) * (1 - ss(cl(x, 0, 0.55)));
    const alpha = fade * (1 - outCubic(cl(x, 0.45, 1)));
    const sm = screen.material;
    sm.emissiveMap = tex[from] || tex[0] || sm.emissiveMap; U.tB.value = tex[to] || tex[0] || U.tB.value;
    U.uMix.value = from === to ? 0 : texMix; U.uPower.value = power; sm.opacity = alpha;
    tv.children[0].material.opacity = alpha;
    shadow.material.opacity = alpha * 0.5;
    /* each change sends a soft pulse of light into the room */
    const pulse = from === to ? 0 : Math.sin(Math.PI * cl(m, 0.3, 0.95));
    glow.material.opacity = power * (0.7 + 0.55 * pulse);
    glow.scale.setScalar(1 + 0.18 * pulse);
    /* the halo and the light on the wall take the colour of what is on screen, blending through a swap */
    const cA = (tex[from] && tex[from].userData.avg) || WARM, cB = (tex[to] && tex[to].userData.avg) || WARM;
    tint.copy(cA).lerp(cB, from === to ? 0 : texMix);
    halo.material.color.copy(tint).lerp(WHITE, 0.35); halo.material.opacity = power * (0.32 + 0.25 * pulse) * alpha;
    glow.material.color.copy(WARM).lerp(tint, 0.45);
    const tvW = new THREE.Vector3(); tv.localToWorld(tvW.set(0, 0, -0.1)); tvLight.position.copy(tvW); tvLight.intensity = power * (2.2 + 1.5 * pulse);
    if (wash) {
      const r = Math.round(tint.r * 255), g = Math.round(tint.g * 255), b = Math.round(tint.b * 255);
      wash.style.setProperty('--wx', sx.toFixed(0) + 'px'); wash.style.setProperty('--wy', sy.toFixed(0) + 'px');
      wash.style.setProperty('--wr', (sw * 1.6).toFixed(0) + 'px'); wash.style.setProperty('--wc', r + ',' + g + ',' + b);
      wash.style.opacity = (power * (0.18 + 0.32 * pulse)).toFixed(3);
    }

    /* hand: only there for a change. It comes up from below the frame, touches the right of the screen,
       drags the picture left and sinks away again, so the room is empty between projects */
    const AR = 9 / 16, touchR = [0.34, -0.04, 0.02], touchL = [-0.3, -0.02, 0.02];
    let tip = null, sink = 1;
    if (from !== to) {
      let P;
      if (m < 0.3) { P = touchR; sink = 1 - outCubic(m / 0.3); }
      else if (m < 0.75) { P = lerp3(touchR, touchL, ss((m - 0.3) / 0.45)); sink = 0; }
      else { P = touchL; sink = ss((m - 0.75) / 0.25); }
      tip = tv.localToWorld(new THREE.Vector3(...P));
      tip.y -= sink * H * 0.8; tip.x += sink * sw * 0.35;
      hand.position.copy(tip);
      hand.scale.setScalar(sw * 0.27);
      hand.rotation.set(-0.25, 0.2, L(0.5, 0.3, ss((m - 0.3) / 0.45)));
    }
    hand.visible = !!tip && sink < 0.999 && power > 0.5;
    hCanvas.style.opacity = hand.visible ? '1' : '0';
    if (hand.visible || hCanvas.dataset.drawn) { R2.render(hScene, cam); hCanvas.dataset.drawn = hand.visible ? '1' : ''; }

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
    if (hCanvas) hCanvas.style.opacity = '0';
    if (wash) wash.style.opacity = '0';
    if (cap) { cap.style.opacity = '0'; cap.style.visibility = 'hidden'; cap.classList.remove('live'); }
    if (panned && img) { img.style.objectPosition = ''; panned = false; }
  }

  window.PavilionTV = TV;
})();
