/* Hero 3D: two skill orbits, moving in opposite directions (teach and learn). */
(async function () {
  var hero = document.querySelector('section[aria-labelledby="hero-heading"]');
  var host = hero && hero.querySelector('[class*="lg:col-span-5"]');
  // Login / Sign up: subtle version on the brand panel, desktop only.
  var subtle = !hero;
  if (subtle) {
    if (!matchMedia('(min-width: 768px)').matches) return;
    hero = host = document.querySelector('[class*="md:w-[45%]"]');
  }
  if (!host) return;
  try {
    var THREE = await import('https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js');
    var renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    var canvas = renderer.domElement;
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText = 'position:absolute;left:-15%;top:-12%;width:130%;height:124%;pointer-events:none;z-index:0';
    if (subtle) canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:-1;opacity:.35';
    if (subtle) { host.style.position = 'relative'; host.style.isolation = 'isolate'; }
    host.prepend(canvas);

    var scene = new THREE.Scene();
    var camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
    camera.position.z = 12;
    scene.add(new THREE.AmbientLight(0xffffff, 1.6));
    var light = new THREE.DirectionalLight(0xffffff, 2);
    light.position.set(3, 5, 6);
    scene.add(light);

    var world = new THREE.Group();
    scene.add(world);
    var shapes = [new THREE.IcosahedronGeometry(0.28), new THREE.OctahedronGeometry(0.3), new THREE.BoxGeometry(0.36, 0.36, 0.36)];

    function orbit(color, tiltX, tiltY, speed) {
      var tilt = new THREE.Group(), spin = new THREE.Group();
      tilt.rotation.set(tiltX, tiltY, 0);
      tilt.add(new THREE.Mesh(new THREE.TorusGeometry(4, 0.025, 8, 128),
        new THREE.MeshBasicMaterial({ color: color, transparent: true, opacity: 0.55 })));
      for (var i = 0; i < (subtle ? 2 : 4); i++) {
        var m = new THREE.Mesh(shapes[i % 3], new THREE.MeshStandardMaterial({ color: i === (subtle ? 1 : 3) ? 0xF59E0B : color, roughness: 0.35, flatShading: true }));
        var a = i * (subtle ? Math.PI : Math.PI / 2);
        m.position.set(Math.cos(a) * 4, Math.sin(a) * 4, 0);
        spin.add(m);
      }
      tilt.add(spin);
      world.add(tilt);
      return { spin: spin, speed: speed };
    }
    var orbits = [orbit(0x4F46E5, 1.1, 0.35, 0.35), orbit(0x14B8A6, 1.1, -0.45, -0.28)];

    function resize() {
      var w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.position.z = Math.max(12, 12.5 / camera.aspect);
      camera.updateProjectionMatrix();
    }
    var mx = 0, my = 0;
    if (!subtle) hero.addEventListener('pointermove', function (e) {
      mx = e.clientX / innerWidth - 0.5;
      my = e.clientY / innerHeight - 0.5;
    }, { passive: true });

    var clock = new THREE.Clock();
    function draw() {
      var dt = Math.min(clock.getDelta(), 0.05);
      orbits.forEach(function (o) {
        o.spin.rotation.z += o.speed * dt * (subtle ? 0.4 : 1);
        o.spin.children.forEach(function (m) { m.rotation.x += dt; m.rotation.y += dt * 0.7; });
      });
      world.rotation.y += (mx * 0.5 - world.rotation.y) * 0.05;
      world.rotation.x += (my * 0.3 - world.rotation.x) * 0.05;
      renderer.render(scene, camera);
    }
    var still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    new ResizeObserver(function () { resize(); draw(); }).observe(canvas);
    if (!still) new IntersectionObserver(function (es) {
      renderer.setAnimationLoop(es[0].isIntersecting ? draw : null);
    }).observe(hero);
  } catch (err) {
    console.warn('3D hero not loaded:', err);
  }
})();
