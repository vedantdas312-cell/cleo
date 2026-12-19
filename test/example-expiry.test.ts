import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { ExamplePages } from '../src/review/example.ts';

test('expired example cannot be opened',async()=>{
  const pages=new ExamplePages('https://example.test');
  const result=pages.issue({topic:'timing',title:'Example',steps:[{outcome:'A delay.',assumption:'No extension.'}],
    question:'Any extension?',next:'Check terms.'},{channel:'imessage',isDirect:true},Date.now()-900001);
  const server=createServer(async(req,res)=>{
    if(!await pages.handle(req,res,new URL(req.url!,'https://example.test'))){res.writeHead(404);res.end();}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    const response=await fetch('http://127.0.0.1:'+(server.address() as {port:number}).port+new URL(result.web_url).pathname);
    assert.equal(response.status,410);assert.match(await response.text(),/Example unavailable/);
  }finally{server.close();}
});
