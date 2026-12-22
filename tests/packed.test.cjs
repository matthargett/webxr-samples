// SPDX-License-Identifier: MIT
// Run with node --test from the repository root. These tests check command
// generation against recording GL and GPU objects. They do not render pixels.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function renderer(file, name, globals = {}) {
  const code = fs.readFileSync('js/render/core/' + file + '.js', 'utf8');
  const start = code.indexOf('export class ' + name);
  assert.notEqual(start, -1);
  return vm.runInNewContext(code.slice(start + 7) + '\n' + name, globals);
}

const Renderer = renderer('renderer', 'Renderer', {
  RENDER_ORDER: {DEFAULT: 0},
  vec3: {create: () => [], clone: a => [...a]},
  DEF_LIGHT_DIR: [0, 0, 0], DEF_LIGHT_COLOR: [1, 1, 1],
});
const GPURenderer = renderer('renderer-gpu', 'GPURenderer', {
  GPUTextureUsage: {RENDER_ATTACHMENT: 1, COPY_SRC: 2},
});

function views(array = false) {
  const xrColor = {};
  return ['left', 'right'].map((eye, i) => ({
    eye, eyeIndex: i,
    projectionMatrix: 'P' + i,
    viewMatrix: 'V' + i,
    viewTransform: {position: {x: i, y: 0, z: 0}},
    viewport: {x: array ? 0 : i * 1280, y: 0, width: 1280, height: 1440},
    xrColor, xrSlice: i,
  }));
}

function webgl(packed, native) {
  const draws = [], uniforms = {}, viewports = [];
  const gl = {
    getExtension: name => native && name === 'OVR_multiview2' ? {} : null,
    getShaderPrecisionFormat: () => ({precision: 23}),
    uniformMatrix4fv: (name, transpose, value) => { uniforms[name] = value; },
    uniform1f: (name, value) => { uniforms[name] = value; },
    viewport: (...args) => viewports.push(args),
    drawArrays: () => draws.push(1),
    drawArraysInstanced: (mode, first, count, instances) => draws.push(instances),
  };
  const r = new Renderer(gl, {packedStereo: packed});
  const uniform = {
    LEFT_VIEW_MATRIX: 'left', RIGHT_VIEW_MATRIX: 'right', splitX: 'split',
    LEFT_PROJECTION_MATRIX: 'lp', RIGHT_PROJECTION_MATRIX: 'rp',
  };
  const material = {bind() {}, _program: {use() {}, uniform}};
  const instance = {};
  const primitive = {_material: material, _instances: [instance], _elementCount: 3};
  r._bindMaterialState = r._bindPrimitive = () => {};
  r._renderPrimitives = [[primitive]];
  const root = {markActive(id) { instance._activeFrameId = primitive._activeFrameId = id; }};
  return {draws, uniforms, viewports, r, draw: list => r.drawViews(list, root)};
}

test('retain per-eye rendering by default and prefer a native extension', () => {
  const original = webgl(false, false);
  original.draw(views());
  assert.deepEqual(original.draws, [1, 1]);
  assert.equal(webgl(true, true).r.packedStereo, false);
});

test('inline and packed stereo can share a renderer without sharing camera matrices', () => {
  const {draw, draws, viewports, uniforms} = webgl(true, false);
  draw(views().slice(0, 1));
  assert.equal(uniforms.split, -1);
  draw(views());
  assert.deepEqual(draws, [1, 2]);
  assert.deepEqual(viewports.at(-1), [0, 0, 2560, 1440]);
  assert.deepEqual([uniforms.left, uniforms.right, uniforms.lp, uniforms.rp, uniforms.split],
      ['V0', 'V1', 'P0', 'P1', 1280]);
  assert.throws(() => draw(views().reverse()), /adjacent/);
  assert.throws(() => draw(views(true)), /adjacent/);
});

for (const sampleCount of [1, 4]) {
  test('WebGPU maps two instances to separate slices at ' + sampleCount + ' samples', () => {
    const events = [];
    const pass = {
      setBindGroup() {}, setPipeline() {},
      draw: (vertices, count) => events.push(['draw', vertices, count]),
      end: () => events.push('end'),
    };
    const encoder = {
      beginRenderPass(desc) {
        assert.equal(!!desc.colorAttachments[0].resolveTarget, sampleCount === 4);
        return pass;
      },
      copyTextureToTexture(from, to, size) {
        events.push(['copy', from.origin[0], to.origin[2], ...size]);
      },
      finish() { return {}; },
    };
    const r = Object.create(GPURenderer.prototype);
    Object.assign(r, {
      _device: {
        createCommandEncoder: () => encoder,
        createTexture: ({size}) => ({
          width: size[0], height: size[1], createView: () => ({}), destroy() {},
        }),
        queue: {writeBuffer() {}, submit: () => events.push('submit')},
      },
      _frameId: 1, packedStereo: true, _sampleCount: sampleCount,
      _msaaDepthAttachments: [], _msaaColorAttachments: [],
      _getFrameUniform: () => ({}), _getModelUniform: () => ({}),
      _writeViewInstancingFrameUniform() {}, _createMaterialBindGroup() {},
      _renderPrimitives: [[{
        _activeFrameId: 1, _pipeline: {}, _elementCount: 3, _attributeBuffers: [],
        _instances: [{_activeFrameId: 1}],
      }]],
    });
    const pair = views(true);
    r._drawPackedStereo(pair);
    assert.deepEqual(events, [
      ['draw', 3, 2], 'end',
      ['copy', 0, 0, 1280, 1440, 1], ['copy', 1280, 1, 1280, 1440, 1],
      'submit',
    ]);
    pair[1].xrSlice = 0;
    assert.throws(() => r._drawPackedStereo(pair), /pair/);
  });
}
