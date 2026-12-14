import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {verifyDrawAccess} from '../server/drawAccess.js';
const env={FLOW_DRAW_ACCESS_ISSUER:'https://test.cloudflareaccess.com',FLOW_DRAW_ACCESS_AUD:'draw'};
const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const jwk={...publicKey.export({format:'jwk'}),kid:'test'};
const fetcher=async()=>({ok:true,json:async()=>({keys:[jwk]})});
const encode=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
const token=(claims={})=>{
  const body=encode({alg:'RS256',kid:'test'})+'.'+encode({iss:env.FLOW_DRAW_ACCESS_ISSUER,aud:['draw'],exp:Date.now()/1000+120,...claims});
  return body+'.'+sign('RSA-SHA256',Buffer.from(body),privateKey).toString('base64url');
};
assert.equal(await verifyDrawAccess(token(),env,fetcher),true);
assert.equal(await verifyDrawAccess(token({aud:['other']}),env,fetcher),false);
assert.equal(await verifyDrawAccess(token({exp:0}),env,fetcher),false);
assert.equal(await verifyDrawAccess(token()+'a',env,fetcher),false);
assert.equal(await verifyDrawAccess(token(),{},fetcher),false);
assert.equal(await verifyDrawAccess(undefined,env,fetcher),false);
console.log('Draw Access JWT verification passed');
