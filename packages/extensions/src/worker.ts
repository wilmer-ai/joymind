import { Worker } from 'node:worker_threads';
import { z } from 'zod';

// Fixed host bootstrap, also usable from an ASAR or bundled CLI. No manifest data
// is interpolated into this source. Untrusted code is *only* a Wasm module.
const bootstrap = String.raw`
const {parentPort,workerData: m}=require('node:worker_threads');
if(m.v!==1 || !['check','invoke'].includes(m.op)) throw Error();
const bytes=Buffer.from(m.module,'base64');
let p=8;
function uint(){
  let n=0;
  for(let i=0;i<5 && p<bytes.length;i++){
    const b=bytes[p++];
    n+=(b&127)*2**(7*i);
    if(b<128 && n<=4294967295) return n;
  }
  throw Error();
}
// Reject imports, tables, start functions, tags and unbounded/shared memories
// before compilation. The engine validates the complete binary afterwards.
let memory=false;
while(p<bytes.length){
  const section=bytes[p++];
  const size=uint(),end=p+size;
  if(end>bytes.length || ![0,1,3,5,6,7,10,11,12].includes(section)) throw Error();
  if(section===5){
    if(memory || uint()!==1 || uint()!==1 || uint()<1 || uint()>16 || p!==end) throw Error();
    memory=true;
  }
  p=end;
}
if(!memory) throw Error();
const mod=new WebAssembly.Module(bytes);
const instance=new WebAssembly.Instance(mod,{});
const {memory:mem,run}=instance.exports;
if(!(mem instanceof WebAssembly.Memory)||typeof run!=='function'||run.length!==1)throw Error();
let text='';
if(m.op==='invoke'){
  const input=Buffer.from(m.input,'utf8');
  new Uint8Array(mem.buffer).set(input);
  const len=run(input.length);
  if(!Number.isInteger(len)||len<0||len>32768) throw Error();
  text=new TextDecoder('utf-8',{fatal:true}).decode(new Uint8Array(mem.buffer,0,len));
}
parentPort.postMessage({v:1,text});
`;
export const replySchema = z.strictObject({ v: z.literal(1), text: z.string().max(32768) });
let active = 0;
export async function sandbox(module: string, input?: string, signal?: AbortSignal, timeout = 2500) {
  signal?.throwIfAborted();
  if (active >= 4) throw Error('Extension host busy');
  if (module.length > 131072 || Buffer.byteLength(input ?? '') > 32768) throw Error('Extension input exceeds limit');
  const worker = new Worker(bootstrap, {
    eval: true,
    workerData: { v: 1, op: input === undefined ? 'check' : 'invoke', module, input },
    env: {},
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 32, maxYoungGenerationSizeMb: 8, stackSizeMb: 2 },
  });
  active++;
  let cancel = () => {};
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      cancel = () => reject(Error('Extension cancelled'));
      const stop = () => reject(Error('Extension rejected or stopped'));
      worker
        .once('error', stop)
        .once('exit', stop)
        .once('messageerror', stop)
        .once('message', (data: unknown) => {
          const result = replySchema.safeParse(data);
          if (result.success) resolve(result.data.text);
          else stop();
        });
      timer = setTimeout(() => reject(Error('Extension timeout')), timeout);
      signal?.addEventListener('abort', cancel, { once: true });
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    await worker.terminate().finally(() => {
      active--;
    });
  }
}
