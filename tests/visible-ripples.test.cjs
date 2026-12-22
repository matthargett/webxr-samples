// SPDX-License-Identifier: MIT
// Run from the webxr-samples tree after applying the ripple change.
const test = require('node:test');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const doc = fs.readFileSync('webgpu/input-selection-benchmark.html', 'utf8');
const definitions = doc.match(/const SHAPE_DEFINITIONS = (\[[\s\S]*?\]);/)[1];
const animator = doc.slice(doc.indexOf('class RippleAnimator'), doc.indexOf('function orthoZO'));
let now = 0;
const [shapes, RippleAnimator] = vm.runInNewContext(`
  const RIPPLE_WORKGROUP_SIZE = 128;
  const RIPPLE_AMPLITUDE = 0.04;
  ${animator};
  [${definitions}, RippleAnimator]
`, { performance: { now: () => now } });

test('update visible meshes once across count changes and shared shapes', () => {
  const writes = [];
  const dispatches = [];
  let boundMesh;
  const pass = {
    setPipeline() {},
    setBindGroup(slot, mesh) { boundMesh = mesh; },
    dispatchWorkgroups() { dispatches.push(boundMesh); },
    end() {},
  };
  const device = {
    createCommandEncoder: () => ({ beginComputePass: () => pass, finish() {} }),
    queue: {
      writeBuffer(id, offset, value) { writes.push({ id, time: value[0] }); },
      submit() {},
    },
  };
  const a = Object.create(RippleAnimator.prototype);
  Object.assign(a, {
    device,
    paramData: new Float32Array(8),
    elapsedTime: 0,
    lastUpdateTimestamp: 0,
    primitives: Array.from({ length: 9 }, (_, i) => ({
      bindGroup: i, paramBuffer: i, vertexCount: 100, phase: i,
    })),
  });
  for (const count of [2, 3, 9, 10, 20, 2, 20]) {
    now += 15;
    a.setActiveShapes(shapes, count);
    writes.length = dispatches.length = 0;
    a.update();
    const expected = [...new Set(shapes.slice(0, count).map(s => s.primitive))].sort();
    assert.deepEqual(dispatches, expected);
    assert.deepEqual(writes.map(w => w.id), expected);
    for (const write of writes) {
      assert.ok(Math.abs(write.time - (now - 15) / 1000) < 1e-6);
    }
  }
});
