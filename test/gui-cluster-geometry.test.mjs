import assert from'node:assert/strict';import test from'node:test';import{clusterCamera,interpolateCamera}from'../gui/app/cluster-geometry.mjs';
import { buildCanvasModel } from '../gui/app/canvas-model.mjs';
test('all clusters remain inside the fit even beyond the old minimum zoom',()=>{
  const boxes=[{x:-10000,y:-6000,width:300,height:200},{x:12000,y:7000,width:300,height:200}],viewport={width:736,height:818};
  const camera=clusterCamera(boxes,viewport);assert.ok(camera.zoom<0.25);
  for(const b of boxes){assert.ok(b.x*camera.zoom+camera.x>=47.99);assert.ok(b.y*camera.zoom+camera.y>=47.99);
    assert.ok((b.x+b.width)*camera.zoom+camera.x<=viewport.width-47.99);assert.ok((b.y+b.height)*camera.zoom+camera.y<=viewport.height-47.99);}
});
test('cluster flight and reduced-motion final position use one deterministic target',()=>{
  const from={x:0,y:0,zoom:1},to=clusterCamera([{x:20,y:48,width:720,height:690}],{width:736,height:818});
  assert.deepEqual(interpolateCamera(from,to,0),from);assert.deepEqual(interpolateCamera(from,to,1),to);
  assert.deepEqual(interpolateCamera(from,to,2),to);assert.deepEqual(clusterCamera([],{width:736,height:818}),from);
});

test('the existing camera fits the agents and the projects that hold them, and draws no box for a repository or a frame', () => {
  const group = (id, members) => ({ id, title: id, members, link: { kind: 'none' } });
  const snapshot = { units: [{ id: 'root:one', unit: 'one', role: 'executor', clusterId: 'repo' }], groups: [group('repo', ['root:one']), group('empty', [])],
    layout: { nodes: { 'root:one': { x: -2000, y: 80 } }, cards: { 'note:memo': { x: 2000, y: 400 } }, frames: { empty: { x: 300, y: -300 } }, groups: { 'cluster:empty': { x: 300, y: -300 } } },
    canvas: { cards: [{ id: 'memo', kind: 'note', title: 'Memo', text: 'Scope.' }], groups: [{ id: 'empty', members: [] }] } };
  for (const far of [0, 1]) {
    const model = buildCanvasModel(snapshot, { far });
    const bounds = [...model.cards.map(card => ({ x: card.box.x, y: card.box.y, width: card.box.w, height: card.box.h })),
      ...model.projects.map(project => ({ x: project.bounds.x, y: project.bounds.y, width: project.bounds.w, height: project.bounds.h }))];
    const viewport = { width: 730, height: 816 }, view = clusterCamera(bounds, viewport, 48, 1.15);
    assert.equal(model.projects.length, 2);
    assert.equal(model.frames.length, 0);
    assert.equal(model.cards.length, 2, 'one agent and the note');
    for (const box of bounds) {
      assert.ok(box.x * view.zoom + view.x >= 47.99);
      assert.ok(box.y * view.zoom + view.y >= 47.99);
      assert.ok((box.x + box.width) * view.zoom + view.x <= viewport.width - 47.99);
      assert.ok((box.y + box.height) * view.zoom + view.y <= viewport.height - 47.99);
    }
    assert.equal(model.cards[0].unit.clusterId, 'repo');
  }
});
