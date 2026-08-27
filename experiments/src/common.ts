import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export function fail(message: string): never { console.error(`Experiment aborted: ${message}`); process.exitCode = 1; throw new Error(message); }
export async function csv(name: string, header: string[], rows: Array<Array<string | number>>) { const output = resolve('output'); await mkdir(output, { recursive: true }); const quote=(value:string|number)=>`"${String(value).replaceAll('"','""')}"`; await writeFile(resolve(output,name), [header,...rows].map(row=>row.map(quote).join(',')).join('\n')+'\n'); }
export function spearman(a: number[], b: number[]) { if(a.length!==b.length||a.length<2) return NaN; const rank=(v:number[])=>v.map((x)=>1+v.filter(y=>y>x).length); const x=rank(a),y=rank(b),mx=x.reduce((s,v)=>s+v,0)/x.length,my=y.reduce((s,v)=>s+v,0)/y.length; const n=x.reduce((s,v,i)=>s+(v-mx)*(y[i]!-my),0); const d=Math.sqrt(x.reduce((s,v)=>s+(v-mx)**2,0)*y.reduce((s,v)=>s+(v-my)**2,0)); return d===0?NaN:n/d; }
