const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const event = () => ({addListener(fn) { this.send = fn; }});
const onConnect = event(), onInstalled = event(), onClicked = event(), output = [];
let pulse = null, close;
const native = {
  onMessage:event(), onDisconnect:event(), disconnect(){},
  postMessage(m){ output.push(JSON.parse(JSON.stringify(m))); }
};
const runtime = {id:'test', onConnect, onInstalled, connectNative(name){
  assert.equal(name, 'kr.deepseekchan.codex'); return native;
}};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../extension/relay.js'),'utf8'),{
  chrome:{runtime,action:{onClicked,setTitle(){},setBadgeText(){}}},
  setInterval(fn,ms){assert.equal(ms,4000);pulse=fn;return 1;},clearInterval(){pulse=null;},
  setTimeout(fn){close=fn;},clearTimeout(){close=null;}
});
function tab(url='https://chatgpt.com/'){
  const port = {name:'chatgpt-state-v1', sender:{id:runtime.id,frameId:0,url},
    onMessage:event(),onDisconnect:event(),disconnect(){ this.closed=true; this.onDisconnect.send?.(); }};
  onConnect.send(port);
  return port;
}
const first=tab(), second=tab(), unrelated=tab();
assert(tab('https://example.org/').closed);
unrelated.onMessage.send({state:'idle'});
unrelated.onMessage.send({state:'working',extra:'forbidden'});
assert.equal(output.length,0);
const send=(port,state)=>port.onMessage.send({state});
send(first,'thinking'); send(second,'working'); pulse();
first.disconnect();
send(second,'done');
assert.deepEqual(output.map(x=>x.state),['thinking','working','working','working','done']);
assert.equal(pulse,null);
const third=tab(); send(third,'thinking'); third.disconnect();
assert.deepEqual(output.at(-1),{state:'idle'});
assert(output.every(m=>Object.keys(m).length===1)); close();
onInstalled.send(); onClicked.send(); assert.deepEqual(output.slice(-2),[{state:'hello'},{state:'hello'}]);
console.log('PASS · multi-tab relay / 4 s heartbeat / rejected metadata / tab close');
