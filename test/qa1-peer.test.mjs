import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,readdir} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {world,packet,serialize,syncFor,cardRecord} from './qa1-helpers.mjs';
import {applyPack} from '../engine/sync/apply.mjs';
import {createCluster,patchCluster} from '../engine/service/clusters.mjs';
import {editChatMetadata} from '../engine/service/chats.mjs';
import {hashBytes,replaceHeader} from '../engine/service/identity.mjs';
import {readCanvas} from '../engine/service/canvas.mjs';
import {readProjection} from '../engine/service/projection.mjs';
async function clusterPacket(t,{foreignAssignment=false,unknownMember=false}={}) {
 const {context}=await world(t),cluster=await createCluster(context,{title:'Original',members:['root:one'],parentId:null,link:{kind:'none'},machine:'DESKTOP',confirmed:true});
 const groupPath=`user/gui/groups/${cluster.id}.json`,chatPath=`user/relay/chats/${cluster.id}/chat.md`;
 const before=await readFile(path.join(context.paths.mind,groupPath)),beforeChat=await readFile(path.join(context.paths.mind,chatPath));
 const members=unknownMember?['root:one','root:missing']:['root:one'];
 const afterChat=editChatMetadata(beforeChat,{title:'Peer title',members:['root:master',...members]});
 const record={...JSON.parse(before),title:'Peer title',members,chatRevision:hashBytes(afterChat)};
 const records=[{relative:groupPath,raw:serialize(record),before},{relative:chatPath,raw:afterChat,before:beforeChat}];
 if(foreignAssignment) {const relative='user/state/one.md',old=await readFile(path.join(context.paths.mind,relative)); records.push({relative,before:old,raw:replaceHeader(replaceHeader(old,'cluster-id',cluster.id),'workspace-revision',randomUUID())});}
 return {context,groupPath,before,body:packet(context,records)};
}
test('QA1 valid peer cluster metadata and its replay apply without quarantine or data loss',async t=>{
 const {context,groupPath,body}=await clusterPacket(t),sync=syncFor(context);
 const first=await applyPack(sync,body); assert.equal(first.status,'applied'); const before=await readFile(path.join(context.paths.mind,groupPath));
 const replay=await applyPack(sync,body); console.log(`QA1_PEER_REPLAY status=${replay.status}`);
 assert.deepEqual(await readFile(path.join(context.paths.mind,groupPath)),before);
 const dir=path.join(context.paths.localDirectory,'received/groups'); for(const name of await readdir(dir).catch(()=>[])) if(name.endsWith('.json')) assert.notEqual(JSON.parse(await readFile(path.join(dir,name))).phase,'quarantined');
});
test('QA1 a non-owner peer cannot reassign a foreign agent',async t=>{
 const {context,groupPath,before,body}=await clusterPacket(t,{foreignAssignment:true});
 await assert.rejects(applyPack(syncFor(context),body),{code:'invalid_record_owner'});
 assert.deepEqual(await readFile(path.join(context.paths.mind,groupPath)),before);
});
test('QA1 peer membership must reject an agent missing from the shared state inventory',async t=>{
 const {context,groupPath,before,body}=await clusterPacket(t,{unknownMember:true});
 await assert.rejects(patchCluster(context,JSON.parse(before).id,{members:['root:one','root:missing'],machine:'DESKTOP',expectedRevision:hashBytes(before)}),{code:'invalid_members'});
 const result=await applyPack(syncFor(context),body).then(value=>({value}),error=>({error}));
 const actual=JSON.parse(await readFile(path.join(context.paths.mind,groupPath)));
 console.log(`QA1_UNKNOWN_MEMBER accepted=${Boolean(result.value)} members=${actual.members.join(',')} code=${result.error?.code??'none'}`);
 assert.ok(result.error,'A peer packet accepted a nonexistent agent that local patchCluster rejects');
 assert.deepEqual(await readFile(path.join(context.paths.mind,groupPath)),before);
});
test('QA1 incoming peer canvas notes obey the 8000 character limit',async t=>{
 const {context}=await world(t),record=cardRecord(context,{machine:'LAPTOP',text:'x'.repeat(8001)}),relative=`user/gui/canvas/cards/${record.id}.json`;
 const result=await applyPack(syncFor(context),packet(context,[{relative,raw:serialize(record)}])).then(value=>({value}),error=>({error}));
 const cards=(await readCanvas(context)).cards;
 console.log(`QA1_INCOMING_NOTE accepted=${Boolean(result.value)} projectedLength=${cards[0]?.text?.length??0} code=${result.error?.code??'none'}`);
 assert.equal(result.error?.code,'canvas_limit','Incoming peer note bypassed 8000 characters');
});
test('QA1 a peer cannot exceed the canvas budget and disable the entire view',async t=>{
 const {context}=await world(t),records=[];
 for(let i=0;i<251;i++) {const record=cardRecord(context,{machine:'LAPTOP',text:'x'.repeat(64000)}); records.push({relative:`user/gui/canvas/cards/${record.id}.json`,raw:serialize(record)});}
 const applied=await applyPack(syncFor(context),packet(context,records)).then(value=>({value}),error=>({error}));
 let viewCode='none';try{await readProjection(context);}catch(error){viewCode=error.code;}
 console.log(`QA1_PEER_BUDGET accepted=${Boolean(applied.value)} storedBytes=${records.reduce((sum,x)=>sum+x.raw.length,0)} viewCode=${viewCode} applyCode=${applied.error?.code??'none'}`);
 assert.equal(applied.error?.code,'canvas_limit','A peer exceeded the canvas budget and disabled the shared view');
});
