import assert from 'node:assert/strict';

import type { ToolSigns } from '../extension/toolChoice';
import { chooseTool } from '../extension/toolChoice';

const NONE: ToolSigns = {
  hasPoetryLock: false,
  hasPoetryTable: false,
  hasUvLock: false,
  hasUvTable: false,
  inUvWorkspace: false,
};

describe('which tool a project is changed with', () => {
  it('is the tool whose lock is there, whatever else the project shows', () => {
    assert.deepEqual(chooseTool({ ...NONE, hasPoetryTable: true, hasUvLock: true }), {
      tool: 'uv',
    });
    assert.deepEqual(chooseTool({ ...NONE, hasPoetryLock: true, hasUvTable: true }), {
      tool: 'poetry',
    });
  });

  it('is refused when both locks are there', () => {
    const choice = chooseTool({ ...NONE, hasPoetryLock: true, hasUvLock: true });

    assert.equal(choice.tool, undefined);
    assert.match(
      choice.tool === undefined ? choice.reason : '',
      /both a uv\.lock and a poetry\.lock/u,
    );
  });

  it('without a lock, is the tool whose table, workspace or build backend the project shows', () => {
    assert.deepEqual(chooseTool({ ...NONE, hasUvTable: true }), { tool: 'uv' });
    assert.deepEqual(chooseTool({ ...NONE, inUvWorkspace: true }), { tool: 'uv' });
    assert.deepEqual(chooseTool({ ...NONE, buildBackend: 'uv_build' }), { tool: 'uv' });
    assert.deepEqual(chooseTool({ ...NONE, hasPoetryTable: true }), { tool: 'poetry' });
    assert.deepEqual(chooseTool({ ...NONE, buildBackend: 'poetry.core.masonry.api' }), {
      tool: 'poetry',
    });
  });

  it('is refused for signs of both, and for none', () => {
    assert.match(
      JSON.stringify(chooseTool({ ...NONE, hasPoetryTable: true, hasUvTable: true })),
      /signs of both/u,
    );
    assert.match(JSON.stringify(chooseTool(NONE)), /names no tool/u);
    assert.match(
      JSON.stringify(chooseTool({ ...NONE, buildBackend: 'setuptools.build_meta' })),
      /names no tool/u,
    );
    assert.match(
      JSON.stringify(chooseTool({ ...NONE, buildBackend: 'poetry.core' })),
      /names no tool/u,
    );
  });
});
