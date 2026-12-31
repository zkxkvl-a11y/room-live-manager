// Offline only. Never writes production. Supply a complete, frozen RTDB export.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {stageMigration,restoreMigration,canonical} from '../src/services/perf/migration.ts'
const [mode,input,output,epochText]=process.argv.slice(2)
if(!['stage','rollback'].includes(mode)||!input||!output)throw Error('Usage: node scripts/prepare-perf-migration.mjs stage|rollback frozen-export.json private-output-directory [epoch]')
const root=JSON.parse(readFileSync(input,'utf8'))
const control=root.roomLivePerf?.control
if(control?.status!=='frozen')throw Error('A frozen export is required; do not import a moving snapshot')
if(root.roomLiveV2?.config?.active)throw Error('Legacy source is no longer canonical; inspect current deployment first')
mkdirSync(output,{recursive:true,mode:0o700})
const write=(name,value)=>writeFileSync(resolve(output,name),JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600})
if(mode==='stage'){
 if(control.mode!=='legacy'||root.roomLivePerf?.core)throw Error('Existing perf core or wrong source mode; refusing replacement')
 const epoch=Number(epochText??control.epoch),{staged,summary}=stageMigration(root.roomLive,epoch)
 write('perf-staging.json',staged)
 write('manifest.json',{schema:1,sourceSha256:createHash('sha256').update(canonical(root.roomLive)).digest('hex'),epoch,summary,sourceBytes:Buffer.byteLength(JSON.stringify(root.roomLive)),coreBytes:Buffer.byteLength(JSON.stringify(staged.core))})
 console.log('Verified staging prepared. Import ONLY at /roomLivePerf; then export and verify before activation.')
}else{
 if(control.mode!=='perf'||!root.roomLivePerf.core)throw Error('Expected frozen perf source')
 write('legacy-restored.json',restoreMigration(root.roomLivePerf))
 console.log('Latest core, pending records, archive and finance reconstructed. Import ONLY at /roomLive, verify, then switch mode.')
}
