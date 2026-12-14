import {createPublicKey,verify} from 'node:crypto';
let cache;
export async function verifyDrawAccess(token,env,fetcher=fetch){
  const issuer=env.FLOW_DRAW_ACCESS_ISSUER?.trim().replace(/\/$/,'');
  const aud=env.FLOW_DRAW_ACCESS_AUD?.trim();
  if(!issuer||!aud||!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/i.test(issuer)||typeof token!=='string'||token.length>16384)return false;
  try{
    const parts=token.split('.');
    if(parts.length!==3)return false;
    const header=JSON.parse(Buffer.from(parts[0],'base64url').toString('utf8'));
    const claim=JSON.parse(Buffer.from(parts[1],'base64url').toString('utf8'));
    const now=Date.now()/1000;
    if(header.alg!=='RS256'||typeof header.kid!=='string'||claim.iss!==issuer||
      !Array.isArray(claim.aud)||!claim.aud.includes(aud)||typeof claim.exp!=='number'||claim.exp<=now||
      (claim.nbf!==undefined&&(typeof claim.nbf!=='number'||claim.nbf>now)))return false;
    if(cache?.issuer!==issuer||cache.until<Date.now()){
      const response=await fetcher(issuer+'/cdn-cgi/access/certs',{signal:AbortSignal.timeout(5000)});
      if(!response.ok)return false;
      const {keys}=await response.json();
      if(!Array.isArray(keys))return false;
      cache={issuer,keys,until:Date.now()+300000};
    }
    const jwk=cache.keys.find(k=>k.kid===header.kid&&k.kty==='RSA');
    return !!jwk&&verify('RSA-SHA256',Buffer.from(parts[0]+'.'+parts[1]),createPublicKey({key:jwk,format:'jwk'}),Buffer.from(parts[2],'base64url'));
  }catch{return false;}
}
