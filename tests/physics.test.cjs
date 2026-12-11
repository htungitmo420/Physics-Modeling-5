const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../js/physics.js");
const { solve, solveWell, prepareBarrier, transmission } = globalThis.Simulation;
const A = 0.0380998212;
const well = { mode: "well", shape: "rectangle", width: 2, height: 1, mass: 1 };
const barrier = { mode: "barrier", shape: "rectangle", width: 1, height: 0.4, mass: 1 };
const close = (x, y, tolerance) => assert.ok(Math.abs(x - y) < tolerance, `${x} != ${y}`);

function exactWell(config) {
  const kinetic = A / config.mass;
  const limit = config.width * Math.sqrt(config.height / kinetic);
  const levels = [];
  for (let n = 1; n * Math.PI < limit + Math.PI; n++) {
    let left = -config.height, right = 0;
    for (let j = 0; j < 80; j++) {
      const energy = (left + right) / 2;
      const q = Math.sqrt((energy + config.height) / kinetic);
      const kappa = Math.sqrt(-energy / kinetic);
      if (q * config.width + 2 * Math.atan2(q, kappa) < n * Math.PI) left = energy;
      else right = energy;
    }
    levels.push((left + right) / 2);
  }
  return levels;
}

function exactBarrier(config, energy) {
  const kinetic = A / config.mass;
  const delta = energy - config.height;
  if (delta === 0) return 1 / (1 + config.height * config.width ** 2 / (4 * kinetic));
  const argument = config.width * Math.sqrt(Math.abs(delta) / kinetic);
  const f = delta < 0 ? Math.sinh(argument) : Math.sin(argument);
  return 1 / (1 + config.height ** 2 * f ** 2 / (4 * energy * Math.abs(delta)));
}

test("shooting reproduces finite-well levels and fourth-order energy convergence", () => {
  const exact = exactWell(well);
  const coarse = solveWell(well, 128);
  const fine = solveWell(well, 256);
  const result = solveWell(well);
  assert.equal(result.method, "shooting-rk4");
  assert.equal(result.states.length, exact.length);
  exact.forEach((value, i) => {
    close(result.states[i].energy, value, 2e-9);
    const ratio = Math.abs(coarse.states[i].energy - value) / Math.abs(fine.states[i].energy - value);
    assert.ok(ratio > 14 && ratio < 18, `convergence ratio ${ratio}`);
    assert.ok(result.states[i].matchingError < 1e-9);
    assert.ok(result.states[i].curve.every(point => point.every(Number.isFinite)));
  });
});

test("correct number of states for shallow, deep and empty profiles", () => {
  for (const [width, height, mass] of [[0.25, 0.01, 1], [1, 5, 4], [5, 5, 4]]) {
    const config = { ...well, width, height, mass };
    const result = solveWell(config);
    const exact = exactWell(config);
    assert.equal(result.states.length, exact.length);
    result.states.forEach((state, i) => close(state.energy, exact[i], 4e-6));
  }
  assert.equal(solveWell({ ...well, shape: "formula", source: "0" }).states.length, 0);
});

test("a narrow tabulated well is resolved between ordinary mesh nodes", () => {
  const result = solveWell({ ...well, shape: "table", width: 1,
    source: "0 0\n0.5002 0\n0.5004 -80\n0.5006 0\n1 0" });
  assert.equal(result.states.length, 1);
  // Independent high-accuracy continuous shooting reference.
  close(result.states[0].energy, -0.001679732072, 5e-11);
});

test("asymmetric well: left/right matching and normalized analytic tails", () => {
  const config = { ...well, shape: "formula", source: "-0.2-0.8*x/L" };
  const result = solveWell(config, 2048);
  for (const state of result.states) {
    assert.ok(state.matchingError < 1e-8);
    let norm = 0;
    for (let i = 1; i < state.curve.length; i++) {
      const [x0, y0] = state.curve[i - 1], [x1, y1] = state.curve[i];
      norm += (x1 - x0) * (y0 * y0 + y1 * y1) / 2;
    }
    close(norm, 1, 0.002);
  }
});

test("RK4 scattering matches the exact barrier below, at and above its top", () => {
  const prepared = prepareBarrier(barrier);
  for (const energy of [0.000001, 0.04, 0.4, 1, 10, 100, 200]) {
    const result = transmission(prepared.segments, 1, energy);
    close(result.T, exactBarrier(barrier, energy), 1e-7);
    assert.ok(result.fluxError < 1e-7, `flux error ${result.fluxError}`);
    assert.ok(result.T >= 0 && result.T <= 1 && result.R >= 0 && result.R <= 1);
  }
});

test("smooth-barrier RK4 convergence and logarithmic deep tunnelling", () => {
  const config = { ...barrier, shape: "parabola" };
  const at = n => transmission(prepareBarrier(config, n).segments, 1, 0.2).T;
  const ratio = Math.abs(at(64) - at(128)) / Math.abs(at(128) - at(256));
  assert.ok(ratio > 12 && ratio < 20, `convergence ratio ${ratio}`);
  const thick = { ...barrier, width: 5, height: 5, mass: 2000 };
  const result = transmission(prepareBarrier(thick).segments, thick.mass, 0.1);
  assert.equal(result.T, 0);
  assert.ok(Number.isFinite(result.logT) && result.logT < -1000);
  assert.ok(result.fluxError < 1e-10);
});

test("worker payload is serializable and invalid physical inputs are rejected", () => {
  const result = structuredClone(solve({ ...barrier, energyMin: 0.001, energyMax: 3 }));
  assert.equal(result.sweep.length, 321);
  assert.equal(result.method, "rk4-scattering");
  close(transmission(result.segments, 1, 0.4).T, exactBarrier(barrier, 0.4), 1e-10);
  assert.throws(() => transmission(result.segments, 1, 0));
  assert.throws(() => solveWell({ ...well, mass: 0 }));
  assert.throws(() => solveWell({ ...well, shape: "table", source: "0 -1\n1 -1\n0.5 -1" }));
});
