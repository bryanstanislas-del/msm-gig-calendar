// Run: node --test tests/sitemap-pagination.cjs
// Offline regression tests for public sitemap pagination; no network, credentials, or live data.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const fixed = fs.readFileSync(path.join(__dirname,'..','api','sitemap.js'),'utf8');
const base = 'https://calendar.musicscenemagazine.co.uk';
const id = n => n.toString().padStart(8,'0');
const rows = (n, f) => Array.from({length:n},(_,i)=>({id:id(i+1), updated_at:'2026-12-19T10:00:00Z',...f(i+1)}));
function fixture(gigs=2645) {
  return {
    public_gigs: [...rows(gigs,n=>({slug:'gig-'+n,status:'approved'})),{id:id(gigs+1),slug:'private-gig',status:'pending'},{id:id(gigs+2),slug:null,status:'approved'}],
    public_venues: rows(407,n=>({slug:'venue-'+n})),
    public_profiles: [
      ...rows(22,n=>({band_slug:'artist-'+n,profile_type:n%2?'band':'solo_artist',disabled:false})),
      ...rows(4,n=>({id:id(100+n),band_slug:'festival-'+n,profile_type:'festival',disabled:false})),
      {id:id(200),band_slug:'private-artist',profile_type:'band',disabled:true},
      {id:id(201),band_slug:'promoter',profile_type:'promoter',disabled:false}
    ]
  };
}
function mockSupabase(tables, opts={}) {
  const calls=[];
  return {calls,client:{from(table){
    assert.ok(Object.hasOwn(tables,table), 'only public tables expected');
    let f=[], cursor=null, limit=Infinity, order=null, wantsCount=false;
    const q = {
      select(cols, opt){ wantsCount=opt?.count==='exact'; return q; },
      not(k,op,v){ assert.equal(op,'is'); f.push(r=>r[k]!==v); return q; },
      neq(k,v){ f.push(r=>r[k]!==v); return q; },
      eq(k,v){ f.push(r=>r[k]===v); return q; },
      in(k,v){ f.push(r=>v.includes(r[k])); return q; },
      order(k,opts){ assert.equal(k,'id'); assert.equal(opts.ascending,true); order=k; return q; },
      gt(k,v){ assert.equal(k,'id'); cursor=v; return q; },
      limit(n){ limit=n; return q; },
      then(resolve,reject){ try {
        const all=tables[table].filter(r=>f.every(fn=>fn(r)));
        const state={table,cursor,limit,order,wantsCount}; calls.push(state);
        if(opts.fail?.(state)) return resolve({error:{message:'simulated later-page failure'},data:null});
        let eligible=all.filter(r=>cursor===null||r.id>cursor);
        if(order) eligible.sort((a,b)=>a.id.localeCompare(b.id));
        let data=eligible.slice(0,Math.min(limit,opts.maxRows??1000));
        if(opts.mutate) data=opts.mutate(state,data);
        const count=wantsCount?(opts.countOverride?.(state,all.length)??all.length):null;
        return resolve({data,count,error:null});
      }catch(e){ return reject(e); } }
    };
    return q;
  }}};
}
async function run(code,tables,opts={}) {
  const db=mockSupabase(tables,opts);
  const context={module:{exports:{}},require:n=>{assert.equal(n,'@supabase/supabase-js');return {createClient:()=>db.client};},process:{env:{}},console:{error(){}}};
  vm.runInNewContext(code,context,{filename:'sitemap.js'});
  const response={headers:{},statusCode:0,body:'',setHeader(k,v){this.headers[k]=v},status(n){this.statusCode=n;return this;},send(body){this.body=body;return this;}};
  await context.module.exports({},response);
  return { ...response, calls: db.calls, urls: [...response.body.matchAll(/<loc>(.*?)<\/loc>/g)].map(m=>m[1]) };
}
test('fixed handler returns all 3,079 current eligible URLs',async()=>{
  const r=await run(fixed,fixture());
  assert.equal(r.statusCode,200); assert.equal(r.urls.length,3079); assert.equal(new Set(r.urls).size,3079);
  assert.ok(r.urls.includes(base+'/gig/gig-2645'));
  assert.equal(r.urls.filter(u=>u.startsWith(base+'/gig/')).length,2645);
  assert.equal(r.urls.filter(u=>u.startsWith(base+'/venue/')).length,407);
  assert.equal(r.urls.filter(u=>u.startsWith(base+'/artist/')).length,22);
  assert.equal(r.urls.filter(u=>u.startsWith(base+'/festival/')).length,4);
  assert.ok(r.calls.filter(c=>c.table==='public_gigs').length>5);
  assert.equal(r.headers['Content-Type'],'application/xml; charset=utf-8');
});
test('fixed handler includes 60 additional eligible gig URLs after backfill',async()=>{
  const r=await run(fixed,fixture(2705));
  assert.equal(r.urls.length,3139);
});
test('max-row cap below requested page size does not silently truncate',async()=>{
  const r=await run(fixed,fixture(),{maxRows:113});
  assert.equal(r.statusCode,200);assert.equal(r.urls.length,3079);
});
test('exact page boundary succeeds, including final empty response',async()=>{
  const r=await run(fixed,fixture(1000));
  assert.equal(r.urls.filter(u=>u.startsWith(base+'/gig/')).length,1000);
  assert.equal(r.calls.filter(c=>c.table==='public_gigs').length,3);
});
test('empty public listing tables return a valid root-only sitemap',async()=>{
  const r=await run(fixed,{public_gigs:[],public_venues:[],public_profiles:[]});
  assert.equal(r.statusCode,200);assert.deepEqual(r.urls,[base+'/']);
});
test('pending, disabled, unsupported and missing-slug records stay excluded',async()=>{
  const f=fixture();
  f.public_gigs.push({id:'99999999',slug:'',status:'approved'});
  const r=await run(fixed,f);
  assert.ok(r.urls.every(u=>!/(private-|promoter|gig\/$|gig\/null$)/.test(u)));
  assert.equal(r.urls.length,3079);
});
test('later-page failure returns retryable error, not partial XML',async()=>{
  const r=await run(fixed,fixture(),{fail:s=>s.table==='public_gigs'&&s.cursor!==null});
  assert.equal(r.statusCode,503);assert.equal(r.headers['Cache-Control'],'no-store');assert.equal(r.headers['Retry-After'],'300');assert.equal(r.urls.length,0);
});
test('initial exact-count mismatch fails safely',async()=>{
  const r=await run(fixed,fixture(),{countOverride:(s,n)=>s.table==='public_gigs'?n+1:n});
  assert.equal(r.statusCode,503);assert.equal(r.urls.length,0);
});
test('repeated / unordered row ID fails safely',async()=>{
  const r=await run(fixed,fixture(),{mutate:(s,d)=>s.table==='public_gigs'&&s.cursor&&d.length?[{...d[0],id:s.cursor},...d.slice(1)]:d});
  assert.equal(r.statusCode,503);
});
test('XML escaping, legitimate lastmod, and duplicate-URL defence preserved',async()=>{
  const f={public_profiles:[],public_gigs:[],public_venues:[{id:'1',slug:'a&b',updated_at:'2026-12-18T10:00:00Z'},{id:'2',slug:'a&b',updated_at:'2026-12-19'},{id:'3',slug:'another',updated_at:null}]};
  const r=await run(fixed,f);
  assert.equal(r.statusCode,200);assert.equal(r.urls.length,3);assert.ok(r.body.includes(base+'/venue/a&amp;b'));assert.ok(r.body.includes('<lastmod>2026-12-18</lastmod>'));assert.equal((r.body.match(/<lastmod>/g)||[]).length,1);
});
