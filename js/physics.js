(() => {
  "use strict";

  // ℏ² / (2mₑ) in eV·nm². All solver coordinates use nm.
  const ELECTRON_KINETIC = 0.0380998212;
  const presets = {
    rectangle: () => 1,
    triangle: t => 1 - Math.abs(2 * t - 1),
    parabola: t => 4 * t * (1 - t),
    double: t => 0.08 + 0.92 * Math.sin(2 * Math.PI * t) ** 2,
  };

  function expression(source) {
    const functions = {
      abs: Math.abs, sqrt: Math.sqrt, exp: Math.exp, log: Math.log,
      sin: Math.sin, cos: Math.cos, tan: Math.tan,
    };
    const tokens = source.match(/(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|[a-z]+|[^\s]/gi) || [];
    if (tokens.length > 150 || source.length > 500) {
      throw new Error("Формула слишком длинная.");
    }
    let index = 0;
    const invalid = () => { throw new Error("Проверьте формулу и знаки умножения."); };
    function expect(token) {
      if (tokens[index++] !== token) invalid();
    }
    function primary() {
      const token = tokens[index++];
      if (token === "(") {
        const value = sum();
        expect(")");
        return value;
      }
      if (token === "x") return x => x;
      if (token === "L") return (x, L) => L;
      if (token === "pi") return () => Math.PI;
      if (token && /^[\d.]/.test(token) && Number.isFinite(Number(token))) {
        return () => Number(token);
      }
      if (Object.hasOwn(functions, token)) {
        expect("(");
        const argument = sum();
        expect(")");
        return (x, L) => functions[token](argument(x, L));
      }
      return invalid();
    }
    function unary() {
      if (tokens[index] === "+" || tokens[index] === "-") {
        const sign = tokens[index++] === "-" ? -1 : 1;
        const value = unary();
        return (x, L) => sign * value(x, L);
      }
      const base = primary();
      if (tokens[index] !== "^") return base;
      index++;
      const exponent = unary();
      return (x, L) => base(x, L) ** exponent(x, L);
    }
    function chain(next, operations) {
      let result = next();
      while (Object.hasOwn(operations, tokens[index])) {
        const previous = result;
        const operation = operations[tokens[index++]];
        const right = next();
        result = (x, L) => operation(previous(x, L), right(x, L));
      }
      return result;
    }
    const product = () => chain(unary, { "*": (a, b) => a * b, "/": (a, b) => a / b });
    const sum = () => chain(product, { "+": (a, b) => a + b, "-": (a, b) => a - b });
    const evaluate = sum();
    if (index !== tokens.length) invalid();
    return evaluate;
  }

  function table(source, width) {
    const lines = source.trim().split(/\r?\n/).filter(line => line.trim());
    if (lines.length < 2 || lines.length > 1000) {
      throw new Error("В таблице должно быть от 2 до 1000 строк.");
    }
    const points = lines.map((line, index) => {
      const columns = line.trim().split(/\s*[,;]\s*|\s+/);
      const values = columns.map(Number);
      if (values.length !== 2 || columns.some(value => !value) || !values.every(Number.isFinite)) {
        throw new Error(`Строка ${index + 1} должна содержать два числа.`);
      }
      return values;
    });
    const last = points.length - 1;
    const tolerance = 1e-9 * Math.max(1, width);
    if (Math.abs(points[0][0]) > tolerance || Math.abs(points[last][0] - width) > tolerance) {
      throw new Error("Координаты первой и последней строк должны совпадать с 0 и L.");
    }
    points[0][0] = 0;
    points[last][0] = width;
    if (points.some(([x], i) => i > 0 && x <= points[i - 1][0])) {
      throw new Error("Координаты должны строго возрастать.");
    }
    return points;
  }

  function makeProfile(config) {
    const { mode, shape, width, height, mass, source } = config;
    if (!(width > 0 && mass > 0) || ![width, mass, height].every(Number.isFinite)) {
      throw new Error("Ширина и масса должны быть положительными.");
    }
    let points;
    let potential;
    if (shape === "formula") {
      const evaluate = expression(source);
      potential = x => evaluate(x, width);
    } else if (shape === "table") {
      points = table(source, width);
      potential = x => {
        let left = 0;
        let right = points.length - 1;
        while (right - left > 1) {
          const middle = (left + right) >> 1;
          if (x < points[middle][0]) right = middle;
          else left = middle;
        }
        const [x0, u0] = points[left];
        const [x1, u1] = points[right];
        return u0 + (u1 - u0) * (x - x0) / (x1 - x0);
      };
    } else {
      const sign = mode === "well" ? -1 : 1;
      potential = x => sign * height * presets[shape](x / width);
    }

    function sample(x) {
      const value = potential(x);
      if (!Number.isFinite(value) || Math.abs(value) > 100) {
        throw new Error("Потенциал должен быть конечным и лежать в пределах ±100 эВ.");
      }
      if (mode === "barrier" && (value < 0 || (value === 0 && x > 0 && x < width))) {
        throw new Error("Внутри барьера U(x) должен быть положительным.");
      }
      return value;
    }
    const plot = points
      ? points.map(([x]) => [x, sample(x)])
      : Array.from({ length: 321 }, (_, i) => {
          const x = width * (i / 320);
          return [x, sample(x)];
        });
    return { sample, plot, points, knots: shape === "triangle" ? [0, width / 2, width] : [0, width] };
  }

  // Every table knot is an integration boundary, even for sub-grid features.
  function integrationMesh(profile, width, intervals) {
    if (!Number.isInteger(intervals) || intervals < 16 || intervals > 32768) {
      throw new Error("Число шагов должно быть целым от 16 до 32768.");
    }
    const knots = profile.points?.map(([x]) => x) || profile.knots;
    const segments = [];
    for (let i = 1; i < knots.length; i++) {
      const start = knots[i - 1];
      const length = knots[i] - start;
      const count = Math.max(profile.points ? 4 : 1, Math.ceil(intervals * length / width));
      for (let j = 0; j < count; j++) {
        const x = start + length * j / count;
        const end = start + length * (j + 1) / count;
        segments.push({ x, dx: end - x, u0: profile.sample(x),
          um: profile.sample((x + end) / 2), u1: profile.sample(end) });
      }
    }
    return segments;
  }

  // Classical RK4 applied to y' = z, z' = (U-E)y/A.
  function rk4(y, z, h, q0, qm, q1) {
    const k1y = z;
    const k1z = q0 * y;
    const k2y = z + h * k1z / 2;
    const k2z = qm * (y + h * k1y / 2);
    const k3y = z + h * k2z / 2;
    const k3z = qm * (y + h * k2y / 2);
    const k4y = z + h * k3z;
    const k4z = q1 * (y + h * k3y);
    return [y + h * (k1y + 2 * k2y + 2 * k3y + k4y) / 6,
      z + h * (k1z + 2 * k2z + 2 * k3z + k4z) / 6];
  }

  function shoot(segments, kinetic, energy, fromRight = false, keep = false) {
    const kappa = Math.sqrt(-energy / kinetic);
    let y = 1;
    let z = fromRight ? -kappa : kappa;
    let logScale = 0;
    let nodes = 0;
    const records = keep ? new Array(segments.length + 1) : undefined;
    // A positive rescaling preserves both the boundary condition and zeros.
    const initialNorm = Math.hypot(y, z);
    y /= initialNorm;
    z /= initialNorm;
    const first = fromRight ? segments.length : 0;
    if (keep) records[first] = { y, z, logScale };
    for (let j = 0; j < segments.length; j++) {
      const i = fromRight ? segments.length - 1 - j : j;
      const { dx, u0, um, u1 } = segments[i];
      const before = y;
      [y, z] = rk4(y, z, fromRight ? -dx : dx,
        ((fromRight ? u1 : u0) - energy) / kinetic,
        (um - energy) / kinetic, ((fromRight ? u0 : u1) - energy) / kinetic);
      if ((before > 0) !== (y > 0)) nodes++;
      const norm = Math.hypot(y, z);
      y /= norm;
      z /= norm;
      logScale += Math.log(norm);
      if (keep) records[fromRight ? i : i + 1] = { y, z, logScale };
    }
    const angle = Math.atan2(Math.abs(y), (y < 0 ? -1 : 1) * z);
    const rightAngle = Math.atan2(1, -kappa);
    const count = Math.max(0, Math.floor(nodes + (angle - rightAngle) / Math.PI) + 1);
    return { count, records };
  }

  function solveWell(config, requestedIntervals) {
    const { width, mass } = config;
    const profile = makeProfile(config);
    const kinetic = ELECTRON_KINETIC / mass;
    const depth = Math.max(0, ...profile.plot.map(([, u]) => -u));
    const required = Math.max(512, Math.ceil(12 * width * Math.sqrt(2 * depth / kinetic)));
    const intervals = requestedIntervals ?? Math.min(32768, required);
    const segments = integrationMesh(profile, width, intervals);
    const minimum = segments.reduce((value, { u0, um, u1 }) => Math.min(value, u0, um, u1), 0);
    const upper = -1e-12;
    const total = minimum < upper ? shoot(segments, kinetic, upper).count : 0;
    const states = [];
    const xs = [0, ...segments.map(({ x, dx }) => x + dx)];
    // Join near the deepest point to avoid matching exponentially small tails.
    let join = 0;
    let joinPotential = Infinity;
    for (let i = 0; i < xs.length; i++) {
      const value = profile.sample(xs[i]);
      if (value < joinPotential || (value === joinPotential &&
          Math.abs(xs[i] - width / 2) < Math.abs(xs[join] - width / 2))) {
        joinPotential = value;
        join = i;
      }
    }
    for (let state = 0; state < total; state++) {
      let left = minimum;
      let right = upper;
      for (let step = 0; step < 52; step++) {
        const middle = (left + right) / 2;
        if (shoot(segments, kinetic, middle).count <= state) left = middle;
        else right = middle;
      }
      const energy = (left + right) / 2;
      const forward = shoot(segments, kinetic, energy, false, true).records;
      const backward = shoot(segments, kinetic, energy, true, true).records;
      const alignment = forward[join].y * backward[join].y + forward[join].z * backward[join].z;
      const sign = alignment < 0 ? -1 : 1;
      let wave = xs.map((_, i) => {
        const records = i <= join ? forward : backward;
        const direction = i <= join ? 1 : sign;
        return direction * records[i].y * Math.exp(records[i].logScale - records[join].logScale);
      });
      const kappa = Math.sqrt(-energy / kinetic);
      let integral = (wave[0] ** 2 + wave.at(-1) ** 2) / (2 * kappa);
      for (let i = 0; i < segments.length; i++) {
        integral += segments[i].dx * (wave[i] ** 2 + wave[i + 1] ** 2) / 2;
      }
      const norm = Math.sqrt(integral);
      const orientation = wave[0] < 0 ? -1 : 1;
      wave = wave.map(value => orientation * value / norm);
      const tail = Math.min(4.5 / kappa, 10 * width);
      const curve = [];
      for (let i = 80; i > 0; i--) {
        const x = -tail * i / 80;
        curve.push([x, wave[0] * Math.exp(kappa * x)]);
      }
      const stride = Math.max(1, Math.ceil(segments.length / 1024));
      for (let i = 0; i < segments.length; i += stride) curve.push([xs[i], wave[i]]);
      curve.push([width, wave.at(-1)]);
      for (let i = 1; i <= 80; i++) {
        const x = tail * i / 80;
        curve.push([width + x, wave.at(-1) * Math.exp(-kappa * x)]);
      }
      states.push({ energy, curve, matchingError: Math.abs(
        forward[join].y * backward[join].z - forward[join].z * backward[join].y) });
    }
    return { mode: "well", method: "shooting-rk4", width, profile: profile.plot, states,
      intervals: segments.length, gridLimited: required > intervals };
  }

  function prepareBarrier(config, intervals = 512) {
    const profile = makeProfile(config);
    return { segments: integrationMesh(profile, config.width, intervals), profile: profile.plot };
  }

  function transmission(segments, mass, energy) {
    if (!(energy > 0 && mass > 0) || ![energy, mass].every(Number.isFinite)) {
      throw new Error("Энергия и масса должны быть положительными конечными числами.");
    }
    const kinetic = ELECTRON_KINETIC / mass;
    const k = Math.sqrt(energy / kinetic);
    // Unit outgoing wave at the right boundary. Integrate both complex parts
    // backwards, retaining the removed amplitude in logarithmic form.
    let yr = 1, yi = 0, zr = 0, zi = k, logScale = 0;
    for (let i = segments.length - 1; i >= 0; i--) {
      const { dx, u0, um, u1 } = segments[i];
      const maximumQ = Math.max(Math.abs(u0 - energy), Math.abs(um - energy), Math.abs(u1 - energy)) / kinetic;
      const steps = Math.max(1, Math.ceil(dx * Math.sqrt(maximumQ) / 0.04));
      const h = -dx / steps;
      // Quadratic interpolation supplies U at RK stages when an energetic or
      // heavy particle needs smaller steps than the prepared plotting mesh.
      const u = t => u0 + (4 * um - 3 * u0 - u1) * t + 2 * (u0 - 2 * um + u1) * t * t;
      for (let j = 0; j < steps; j++) {
        const q0 = (u(1 - j / steps) - energy) / kinetic;
        const qm = (u(1 - (j + 0.5) / steps) - energy) / kinetic;
        const q1 = (u(1 - (j + 1) / steps) - energy) / kinetic;
        [yr, zr] = rk4(yr, zr, h, q0, qm, q1);
        [yi, zi] = rk4(yi, zi, h, q0, qm, q1);
        const norm = Math.hypot(yr, yi, zr, zi);
        yr /= norm; yi /= norm; zr /= norm; zi /= norm;
        logScale += Math.log(norm);
      }
    }
    const incoming = Math.hypot(yr + zi / k, yi - zr / k) / 2;
    const reflected = Math.hypot(yr - zi / k, yi + zr / k) / 2;
    const logT = -2 * (logScale + Math.log(incoming));
    const rawT = Math.exp(logT);
    const rawR = (reflected / incoming) ** 2;
    return { T: Math.min(1, rawT), R: Math.min(1, rawR), logT: Math.min(0, logT),
      fluxError: Math.abs(rawR + rawT - 1) };
  }

  function solve(config) {
    if (config.mode === "well") return solveWell(config);
    if (config.mode !== "barrier") throw new Error("Неизвестный режим расчёта.");
    const { segments, profile } = prepareBarrier(config);
    const peak = Math.max(...profile.map(([, value]) => value));
    const maximum = Math.max(config.energyMax, Math.ceil(1.35 * peak));
    if (!(config.energyMin > 0 && maximum > config.energyMin) || !Number.isFinite(maximum)) {
      throw new Error("Требуется 0 < E_min < E_max.");
    }
    const sweep = Array.from({ length: 321 }, (_, i) => {
      const energy = config.energyMin + (maximum - config.energyMin) * i / 320;
      return [energy, transmission(segments, config.mass, energy)];
    });
    return { mode: "barrier", method: "rk4-scattering", width: config.width,
      mass: config.mass, profile, segments, sweep };
  }

  globalThis.Simulation = { solve, solveWell, prepareBarrier, transmission };
})();
