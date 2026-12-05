import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { dispose, makeCoreFixture } from './core-fixture.mjs';
import { canonicalJson, hashBytes } from '../engine/service/identity.mjs';
import { encodePack } from '../engine/sync/pack.mjs';
import { openSync } from '../engine/sync/store.mjs';
export const LIMIT=8000000;
export async function world(t) {
  const fixture=await makeCoreFixture(); t.after(()=>dispose(fixture));
  const context={store:fixture.store,paths:fixture.paths,now:()=>fixture.clock.now,principal:{audience:'desktop',unitId:'root:master'},projects:[]};
  await mkdir(path.join(context.paths.mind,'user/state'),{recursive:true});
  for(const name of ['one','two']) await writeFile(path.join(context.paths.mind,`user/state/${name}.md`),`unit: ${name}\nunit-id: root:${name}\nrole: executor\nstate: out\nmachine: DESKTOP\n\n`);
  return {fixture,context};
}
export function cardRecord(context,extra={}) { const at=new Date(context.now()).toISOString(); return {format:'onem1nd-canvas-card-v1',id:randomUUID(),kind:'note',title:'Seed',text:'x',createdAt:at,updatedAt:at,deleted:false,machine:context.paths.machine,...extra}; }
export const serialize = value=>Buffer.from(canonicalJson(value)+'\n');
export async function seed(context,record,collection='cards') { const dir=path.join(context.paths.mind,'user/gui/canvas',collection); await mkdir(dir,{recursive:true}); const raw=serialize(record); await writeFile(path.join(dir,record.id+'.json'),raw); return raw.length; }
export async function usage(context) { let total=0; for(const collection of ['cards','groups','connections']) { const dir=path.join(context.paths.mind,'user/gui/canvas',collection); for(const name of await readdir(dir).catch(e=>e.code==='ENOENT'?[]:Promise.reject(e))) total+=(await readFile(path.join(dir,name))).length; } return total; }
export async function fill(context,target) {
  let remaining=target-await usage(context); const overhead=serialize(cardRecord(context,{text:''})).length;
  while(remaining>0) { let text=Math.min(8000,remaining-overhead); if(remaining-overhead-text>0&&remaining-overhead-text<overhead) text-=overhead; if(text<0) throw Error('Cannot fill canvas'); const added=await seed(context,cardRecord(context,{text:'x'.repeat(text)})); remaining-=added; }
}
export function packet(context,records,{machine='LAPTOP',sequence=1}={}) {
  const transactionId=randomUUID(), at=new Date(context.now()).toISOString();
  const changes=records.map(({relative,raw,before=null})=>({format:'hivem1nd-change-v1',id:randomUUID(),machine,at,target:{kind:'mind',path:relative},operation:'put',hash:hashBytes(raw),size:raw.length,baseHash:before?hashBytes(before):null,messageId:null,transactionId}));
  return encodePack({machine,sequence,changes,objects:records.map(({raw})=>({hash:hashBytes(raw),raw})),transactions:[{id:transactionId,changeIds:changes.map(x=>x.id)}]});
}
export const syncFor=context=>openSync({store:context.store,paths:context.paths,now:context.now});
