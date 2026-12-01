// Vector display: a beam traces a display list. Each point the beam hits
// keeps the time of the hit. A fresh hit glows bright, then settles to a
// steady level. The beam draws once and the picture stays.
(function () {
  "use strict";

  const canvas = document.querySelector(".monitor canvas");
  if (!canvas) return;

  const DRAW = 6; // seconds for the beam to draw the full picture
  const TAU = 0.6; // seconds for the fresh glow to fall to 1/e
  const STEADY = 0.6; // brightness of the picture after the glow
  const STEP = 0.8; // spacing of phosphor hits along a vector, in screen units
  const SPRITE = 11; // diameter of the beam spot, in screen units
  const GAIN = 0.35;
  const HEAD_GAIN = 1.6; // the beam spot at the head of the trace
  const HEAD_SIZE = 2.5; // head diameter, as a multiple of SPRITE
  const W = 500;
  const H = 235;

  // Stroke font on a 4 x 6 grid, y down.
  const GLYPHS = {
    A: [[[0, 6], [0, 2], [2, 0], [4, 2], [4, 6]], [[0, 4], [4, 4]]],
    B: [[[0, 6], [0, 0], [3, 0], [4, 1], [4, 2], [3, 3], [0, 3]], [[3, 3], [4, 4], [4, 5], [3, 6], [0, 6]]],
    E: [[[4, 0], [0, 0], [0, 6], [4, 6]], [[0, 3], [3, 3]]],
    M: [[[0, 6], [0, 0], [2, 3], [4, 0], [4, 6]]],
    N: [[[0, 6], [0, 0], [4, 6], [4, 0]]],
    O: [[[1, 0], [3, 0], [4, 1], [4, 5], [3, 6], [1, 6], [0, 5], [0, 1], [1, 0]]],
    T: [[[0, 0], [4, 0]], [[2, 0], [2, 6]]],
    Z: [[[0, 0], [4, 0], [0, 6], [4, 6]]],
    ",": [[[1, 5], [1, 6.5], [0, 7.5]]],
  };

  function textStrokes(str, x, y, size) {
    const out = [];
    Array.from(str).forEach((ch, i) => {
      (GLYPHS[ch] || []).forEach((stroke) => {
        out.push(stroke.map(([gx, gy]) => [x + (i * 6 + gx) * size, y + gy * size]));
      });
    });
    return out;
  }

  const LABEL = "BOZEMAN, MONTANA";
  const STROKES = [
    // Ridge line and base, then the three interior facets.
    [[24, 222], [113, 103], [159, 154], [234, 42], [294, 120], [334, 85], [476, 222], [24, 222]],
    [[113, 103], [139, 222], [159, 154]],
    [[234, 42], [259, 222], [294, 120]],
    [[334, 85], [379, 222], [294, 120]],
  ]
    .concat(textStrokes(LABEL, W / 2 - (LABEL.length * 6 - 2) * 1.5, 238, 3))
    .map((stroke) => stroke.map(([x, y]) => [x, y - 33])); // center in the 235 high screen

  // One segment for each beam-on vector. Moves between strokes are blanked
  // and take no time.
  const segs = [];
  let total = 0;
  STROKES.forEach((stroke) => {
    for (let i = 1; i < stroke.length; i++) {
      const [x0, y0] = stroke[i - 1];
      const [x1, y1] = stroke[i];
      const len = Math.hypot(x1 - x0, y1 - y0);
      segs.push({ x0, y0, x1, y1, s0: total, len });
      total += len;
    }
  });
  const speed = total / DRAW;
  segs.forEach((sg) => { sg.t1 = (sg.s0 + sg.len) / speed; });

  // Front panel lamps follow a draw loop for the KV8/I storage tube display
  // control, a PDP-8/I option that drew vectors. IOT codes are from the
  // PiDP-8/I decode table (src/d8tape/iot.h). The loop runs once per vector.
  // Opcodes: 0 AND, 1 TAD, 2 ISZ, 3 DCA, 4 JMS, 5 JMP, 6 IOT, 7 OPR.
  const PROG = [
    { pc: 0o200, op: 1, ac: "x" }, // LOOP, TAD I 10   / X from the list
    { pc: 0o201, op: 6 }, //          LDX  6064
    { pc: 0o202, op: 7, ac: 0 }, //   CLA
    { pc: 0o203, op: 1, ac: "y" }, // TAD I 10         / Y from the list
    { pc: 0o204, op: 6 }, //          LDY  6065
    { pc: 0o205, op: 7, ac: 0 }, //   CLA
    { pc: 0o206, op: 1, ac: "p" }, // TAD I 10         / vector parameters
    { pc: 0o207, op: 6 }, //          EXC  6066        / draw the vector
  ];
  // While the vector draws, AC counts the wait (IAC), so the AC lamps stay busy.
  const WAIT = [
    { pc: 0o210, op: 7, ac: "+" }, // IAC              / count the wait
    { pc: 0o211, op: 6 }, //          SRF  6071        / skip on ready
    { pc: 0o212, op: 5 }, //          JMP .-2
  ];
  const TAIL = [
    { pc: 0o213, op: 6 }, //          CRF  6072        / clear ready
    { pc: 0o214, op: 7, ac: 0 }, //   CLA
    { pc: 0o215, op: 2 }, //          ISZ COUNT
    { pc: 0o216, op: 5 }, //          JMP LOOP
  ];
  const HALT = { pc: 0o217, op: 7 }; // HLT
  // The KV8/I documents do not give the EXC bit layout. This value is a stand-in.
  const PARAM = 0o0041;
  const LOAD = 0.3; // part of each vector spent in PROG; TAIL takes the last 5%
  const LAMP_MS = 60; // shortest time between lamp changes, so blinks are visible
  const WAIT_MS = 70; // time per WAIT step, the same on long and short vectors

  const pcLamps = Array.from(document.querySelectorAll("#reg-pc i"));
  const acLamps = Array.from(document.querySelectorAll("#reg-ac i"));
  const opLamps = Array.from(document.querySelectorAll("#reg-ir i"));
  let ac = 0;
  let lastIns = null;

  function setReg(lamps, value) {
    lamps.forEach((lamp, i) => lamp.classList.toggle("on", ((value >> (11 - i)) & 1) === 1));
  }

  // k is the vector, f the progress along it. k < 0 means the loop is done.
  function updateLamps(k, f = 0, now = 0) {
    let ins = HALT;
    if (k >= 0) {
      if (f < LOAD) ins = PROG[Math.floor((f / LOAD) * PROG.length)];
      else if (f < 0.95) ins = WAIT[Math.floor(now / WAIT_MS) % 3]; // slowed down to be visible
      else ins = TAIL[Math.min(3, Math.floor(((f - 0.95) / 0.05) * 4))];
    }
    const sg = segs[k < 0 ? segs.length - 1 : k];
    if (ins.ac === "x") ac = Math.round((sg.x1 / W) * 1023);
    else if (ins.ac === "y") ac = Math.round((1 - sg.y1 / H) * 1023);
    else if (ins.ac === "p") ac = PARAM;
    else if (ins.ac === 0 && !(k === segs.length - 1 && f >= 0.95)) ac = 0; // the last CLA is skipped, so AC keeps its count at HLT
    else if (ins.ac === undefined && k >= 0 && ins !== lastIns) ac = Math.floor(Math.random() * 0o10000); // AC not used: show noise
    else if (ins.ac === "+") ac = (PARAM + Math.floor(now / WAIT_MS)) & 0o7777;
    lastIns = ins;
    setReg(pcLamps, ins.pc);
    setReg(acLamps, ac);
    opLamps.forEach((lamp, i) => lamp.classList.toggle("on", i === ins.op));
  }

  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const gl = canvas.getContext("webgl", { alpha: false, antialias: false });
  if (!gl) {
    drawFallback();
    return;
  }

  const VERT = `
    attribute vec3 aPoint; // x, y, time of the hit
    uniform vec2 uScale;
    uniform float uTime, uTau, uSteady, uSize;
    varying float vB;
    void main() {
      float age = uTime - aPoint.z;
      vB = age < 0.0 ? 0.0 : mix(uSteady, 1.0, exp(-age / uTau));
      gl_Position = vec4(aPoint.x * uScale.x - 1.0, 1.0 - aPoint.y * uScale.y, 0.0, 1.0);
      gl_PointSize = uSize;
    }`;

  const FRAG = `
    precision mediump float;
    uniform float uGain;
    varying float vB;
    void main() {
      vec2 p = gl_PointCoord * 2.0 - 1.0;
      float r2 = dot(p, p);
      if (r2 > 1.0) discard;
      float core = exp(-r2 * 14.0);
      float halo = exp(-r2 * 3.5) * 0.18;
      vec3 green = vec3(0.45, 1.0, 0.35) * (core + halo) * vB;
      vec3 white = vec3(0.6, 0.8, 0.6) * core * vB * vB * vB * 0.6;
      gl_FragColor = vec4((green + white) * uGain, 1.0);
    }`;

  function shader(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return s;
  }

  const prog = gl.createProgram();
  gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    console.warn("vector display:", gl.getProgramInfoLog(prog));
    return;
  }
  gl.useProgram(prog);

  // Phosphor hits along every vector, each with the time the beam reaches it.
  const pts = [];
  segs.forEach((sg) => {
    const n = Math.max(1, Math.ceil(sg.len / STEP));
    for (let i = 0; i <= n; i++) {
      const f = i / n;
      pts.push(sg.x0 + (sg.x1 - sg.x0) * f, sg.y0 + (sg.y1 - sg.y0) * f, (sg.s0 + sg.len * f) / speed);
    }
  });
  const count = pts.length / 3;
  pts.push(0, 0, 0); // the beam head, updated each frame
  const head = new Float32Array(3);

  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pts), gl.STATIC_DRAW);
  const aPoint = gl.getAttribLocation(prog, "aPoint");
  gl.enableVertexAttribArray(aPoint);
  gl.vertexAttribPointer(aPoint, 3, gl.FLOAT, false, 0, 0);

  const u = (name) => gl.getUniformLocation(prog, name);
  const uTime = u("uTime");
  const uSize = u("uSize");
  const uGain = u("uGain");
  gl.uniform2f(u("uScale"), 2 / W, 2 / H);
  gl.uniform1f(u("uTau"), TAU);
  gl.uniform1f(u("uSteady"), STEADY);
  gl.uniform1f(uGain, GAIN);

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);
  gl.clearColor(0.043, 0.059, 0.039, 1);

  const maxSize = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1];
  let size = SPRITE;

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(canvas.clientWidth * dpr);
    canvas.height = Math.round(canvas.clientHeight * dpr);
    gl.viewport(0, 0, canvas.width, canvas.height);
    size = (SPRITE * canvas.width) / W;
    gl.uniform1f(uSize, Math.min(maxSize, size));
  }

  let start = performance.now();
  let lampAt = 0;
  const END = DRAW + 6 * TAU; // the glow is gone after this time
  let done = still;

  function render(t) {
    gl.uniform1f(uTime, t);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.POINTS, 0, count);
  }

  function frame(now) {
    const t = Math.max(0, (now - start) / 1000);
    if (t >= END) {
      done = true;
      running = false;
      render(END);
      updateLamps(-1);
      return;
    }
    render(t);

    const k = segs.findIndex((sg) => sg.t1 > t);
    if (k >= 0) {
      const sg = segs[k];
      const f = (t * speed - sg.s0) / sg.len;
      head[0] = sg.x0 + (sg.x1 - sg.x0) * f;
      head[1] = sg.y0 + (sg.y1 - sg.y0) * f;
      head[2] = t;
      gl.bufferSubData(gl.ARRAY_BUFFER, count * 12, head);
      gl.uniform1f(uGain, HEAD_GAIN);
      gl.uniform1f(uSize, Math.min(maxSize, size * HEAD_SIZE));
      gl.drawArrays(gl.POINTS, count, 1);
      gl.uniform1f(uGain, GAIN);
      gl.uniform1f(uSize, Math.min(maxSize, size));
      if (now - lampAt >= LAMP_MS) {
        updateLamps(k, f, now);
        lampAt = now;
      }
    } else {
      updateLamps(-1);
    }
    requestAnimationFrame(frame);
  }

  new ResizeObserver(() => {
    resize();
    if (done) render(END);
  }).observe(canvas);

  let running = !still;
  if (still) {
    updateLamps(-1);
  } else {
    requestAnimationFrame(frame);
    // Replay: restart the beam from the beginning on a clear screen.
    const replay = document.querySelector(".panel-replay");
    if (replay) {
      replay.hidden = false;
      replay.addEventListener("click", () => {
        start = performance.now();
        done = false;
        ac = 0;
        if (!running) {
          running = true;
          requestAnimationFrame(frame);
        }
      });
    }
  }

  function drawFallback() {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.strokeStyle = "#b8f58a";
    ctx.lineWidth = 2.2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.shadowColor = "#9cff6a";
    ctx.shadowBlur = 6;
    STROKES.forEach((stroke) => {
      ctx.beginPath();
      stroke.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
    });
    updateLamps(-1);
  }
})();
