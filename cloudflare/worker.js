import { handleAsNodeRequest } from 'cloudflare:node';
import { createApiServer } from './http-adapter.js';
createApiServer().listen(8080);
export default {
  fetch(request,env) {
    const url=new URL(request.url);
    if(url.pathname==='/api'||url.pathname.startsWith('/api/')){
      const headers=new Headers(request.headers);
      headers.set('x-forwarded-host',url.host);
      return handleAsNodeRequest(8080,new Request(request,{headers}));
    }
    return env.ASSETS.fetch(request);
  },
};
