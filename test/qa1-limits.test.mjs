import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {world,seed,cardRecord,fill,usage,LIMIT,serialize} from './qa1-helpers.mjs';
import {createCanvasCard,patchCanvasCard,readCanvas} from '../engine/service/canvas.mjs';
import {createCanvasConnection} from '../engine/service/canvas-connections.mjs';
const note=(context,text='x')=>createCanvasCard(context,{kind:'note',title:'Seed',text});
test('QA1 exactly 8000 Unicode characters accepted; 8001 refused on create and edit',async t=>{
 const {context}=await world(t); const kept=await note(context,'😀'.repeat(8000)); assert.equal([...kept.text].length,8000);
 await assert.rejects(note(context,'😀'.repeat(8001)),{status:413,code:'canvas_limit'});
 await assert.rejects(patchCanvasCard(context,kept.id,{text:'x'.repeat(8001),expectedRevision:kept.revision}),{status:413,code:'canvas_limit'});
});
test('QA1 concurrent note creations race the last of 2000 slots',async t=>{
 const {context}=await world(t); for(let i=0;i<1999;i++) await seed(context,cardRecord(context));
 const results=await Promise.allSettled([note(context),note(context)]);
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1,'Only one creation may use the last note slot');
 assert.equal(results.find(x=>x.status==='rejected').reason.code,'canvas_limit');
 assert.equal((await readCanvas(context)).cards.length,2000);
 await assert.rejects(note(context),{status:413,code:'canvas_limit'});
});
test('QA1 concurrent board creations race the last of 2000 card slots',async t=>{
 const {context}=await world(t),resources=[];
 for(let i=0;i<2001;i++){const resourceId=randomUUID(); resources.push({id:resourceId,kind:'blueprint',project:'shop',path:`docs/flows/${i}.json`}); if(i<1999) {const record=cardRecord(context,{kind:'board',resourceId}); delete record.title; delete record.text; await seed(context,record);}}
 await mkdir(path.join(context.paths.mind,'user/gui'),{recursive:true}); await writeFile(path.join(context.paths.mind,'user/gui/resources.json'),JSON.stringify({format:'hivem1nd-resources-v1',resources}));
 const results=await Promise.allSettled(resources.slice(-2).map(r=>createCanvasCard(context,{kind:'board',resourceId:r.id})));
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1,'Only one creation may use the last card slot');
 assert.equal(results.find(x=>x.status==='rejected').reason.code,'canvas_limit');
 assert.equal((await readCanvas(context)).cards.length,2000);
});
test('QA1 exactly 8 MB accepted; a single creation or edit crossing it is refused',async t=>{
 const {context}=await world(t); const first=await note(context);
 await fill(context,LIMIT-serialize(cardRecord(context)).length); await note(context); assert.equal(await usage(context),LIMIT);
 await assert.rejects(note(context),{status:413,code:'canvas_limit'});
 await assert.rejects(patchCanvasCard(context,first.id,{text:'xx',expectedRevision:first.revision}),{status:413,code:'canvas_limit'});
});
test('QA1 creating a connection must respect the 8 MB stored limit',async t=>{
 const {context}=await world(t); await fill(context,LIMIT); assert.equal(await usage(context),LIMIT);
 const result=await createCanvasConnection(context,{from:'agent:root:one',to:'agent:root:two',kind:'handoff'}).then(value=>({value}),error=>({error}));
 console.log(`QA1_CONNECTION_LIMIT bytes=${await usage(context)} accepted=${Boolean(result.value)} code=${result.error?.code??'none'}`);
 assert.equal(result.error?.code,'canvas_limit','A connection crossed the stored 8 MB cap');
});
