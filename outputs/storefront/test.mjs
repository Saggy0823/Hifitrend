// Run from the storefront folder: node --test test.mjs  (uses a temporary copy, never your data)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

async function start(port, env={}) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shop-'));
  for(const f of ['server.mjs','mailer.mjs','index.html','admin-login.html','help.html','set-recovery-key.mjs'])fs.copyFileSync(f,path.join(dir,f));
  const child=spawn(process.execPath,['server.mjs'],{cwd:dir,env:{...process.env,PORT:String(port),NODE_ENV:'',DEMO_ADMIN_EMAIL:'a@test.in',DEMO_ADMIN_PASSWORD:'Test-Pass-123!',TWILIO_ACCOUNT_SID:'',SMTP_HOST:'',...env}});
  await new Promise((ok,no)=>{child.stdout.once('data',ok);child.once('exit',no)});
  const call=async(method,url,body,headers={})=>{const r=await fetch(`http://127.0.0.1:${port}${url}`,{method,headers,body:body&&JSON.stringify(body)});const t=await r.text();return{status:r.status,data:t.startsWith('{')?JSON.parse(t):t,headers:r.headers,cookie:(r.headers.get('set-cookie')||'').split(';')[0]}};
  let log='';child.stdout.on('data',d=>log+=d);
  return {call,dir,log:()=>log,stop:async()=>{
    if(child.exitCode===null){const gone=new Promise(done=>child.once('exit',done));child.kill();await gone;}
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200});
  }};
}

test('shop API contract and security',async t=>{
  const s=await start(4601);t.after(s.stop);
  const store=await s.call('GET','/api/store');
  for(const k of ['settings','categories','products','banners','offers','features'])assert.ok(k in store.data,k);
  assert.equal((await s.call('GET','/api/store',null,{'If-None-Match':store.headers.get('etag')})).status,304);
  assert.equal((await s.call('GET','/api/admin')).status,401);
  const admin=(await s.call('POST','/api/admin/login',{email:'a@test.in',password:'Test-Pass-123!'})).cookie;
  assert.equal((await s.call('PUT','/api/me',{name:'X'},{Cookie:admin})).status,403);
  const user=(await s.call('POST','/api/auth/register',{name:'T',email:'t@test.in',password:'password123'})).cookie;
  const p=store.data.products.find(x=>x.sizes.length>1);
  const address={fullName:'a',phone:'1',line1:'x',city:'c',region:'r',postal:'1',country:'IN'};
  const order=items=>s.call('POST','/api/checkout',{paymentMethod:'cod',address,items},{Cookie:user});
  const line=(size,quantity)=>({productId:p.id,size,quantity});
  assert.equal((await order([line(p.sizes[0],10),line(p.sizes[1],10)])).status,409);
  const good=await order([line(p.sizes[0],1)]);assert.equal(good.status,201);
  const patch=status=>s.call('PATCH',`/api/admin/orders/${good.data.order.id}`,{status},{Cookie:admin});
  assert.equal((await patch('cancelled')).status,200);
  assert.equal((await patch('processing')).status,409);
  let last;for(let i=0;i<11;i++)last=await s.call('POST','/api/auth/login',{email:'t@test.in',password:'bad'});
  assert.equal(last.status,429);
});

test('production refuses demo phone codes',async t=>{
  const s=await start(4602,{NODE_ENV:'production'});t.after(s.stop);
  const phone='+919000000002';
  assert.equal((await s.call('POST','/api/auth/otp/start',{phone})).status,503);
  assert.equal((await s.call('POST','/api/auth/otp/verify',{phone,code:'123456'})).status,400);
});

test('password reset and admin changes need the recovery key',async t=>{
  const s=await start(4603);t.after(s.stop);
  const key='Abc123-Xyz789_Qrs456-Tuv';
  const admin=(await s.call('POST','/api/admin/login',{email:'a@test.in',password:'Test-Pass-123!'})).cookie;
  const change=k=>s.call('POST','/api/admin/account',{key:k,name:'Boss',email:'boss@test.in'},{Cookie:admin});
  assert.equal((await change(key)).status,403);
  await new Promise((done,fail)=>{const c=spawn(process.execPath,['set-recovery-key.mjs','--replace'],{cwd:s.dir});c.stdout.once('data',()=>c.stdin.end(key+'\n'));c.on('exit',code=>code?fail(code):done())});
  assert.equal((await change('wrong')).status,403);
  assert.equal((await change(key)).status,200);
  const phone='+919000000001';
  assert.equal((await s.call('POST','/api/admin/account',{key,name:'Boss',email:'boss@test.in',phone},{Cookie:admin})).status,200);
  await s.call('POST','/api/auth/otp/start',{phone});
  assert.equal((await s.call('POST','/api/auth/otp/verify',{phone,code:'123456'})).status,403);
  const post=(url,data)=>s.call('POST',url,data);
  assert.equal((await post('/api/admin/forgot/verify',{key:'wrong'})).status,403);
  const {token}=(await post('/api/admin/forgot/verify',{key})).data;
  assert.equal((await post('/api/auth/reset',{token,password:'Another-123'})).status,200);
  assert.equal((await post('/api/auth/reset',{token,password:'Another-456'})).status,401,'token is single use');
  assert.equal((await post('/api/admin/login',{email:'boss@test.in',password:'Another-123'})).status,200);
  assert.equal((await post('/api/auth/login',{email:'boss@test.in',password:'Another-123'})).status,403);
});

test('customer resets the password with an emailed code',async t=>{
  const s=await start(4604);t.after(s.stop);
  const post=(url,data)=>s.call('POST',url,data);
  const email='c@test.in';
  await post('/api/auth/register',{name:'C',email,password:'password123'});
  assert.equal((await post('/api/admin/login',{email,password:'password123'})).status,401);
  assert.equal((await post('/api/auth/forgot',{email})).status,200);
  assert.equal((await post('/api/auth/forgot',{email})).status,429,'resend cooldown');
  await new Promise(r=>setTimeout(r,200));
  const code=s.log().match(/reset code for c@test\.in: (\d{6})/)[1];
  assert.equal((await post('/api/auth/forgot/verify',{email,code:code==='000000'?'111111':'000000'})).status,401);
  const {token}=(await post('/api/auth/forgot/verify',{email,code})).data;
  assert.equal((await post('/api/auth/reset',{token,password:'newpass123'})).status,200);
  assert.equal((await post('/api/auth/login',{email,password:'newpass123'})).status,200);
});
