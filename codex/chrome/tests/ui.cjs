// Optional Playwright test. Runs locally with a fresh Chrome profile and a simulated DOM.
const {chromium} = require('playwright');
const path = require('node:path');
const assert = require('node:assert/strict');
(async () => {
  const browser = await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking']});
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => route.fulfill({status:200,contentType:'text/html',body:
      '<main><form><textarea id="prompt-textarea"></textarea><button type="button" data-testid="send-button">Send</button></form></main>'}));
    await page.goto('https://chatgpt.com/');
    await page.evaluate(() => {
      window.states = [];
      window.chrome = {runtime:{id:'test',connect(){return {
        onDisconnect:{addListener(){}},disconnect(){},postMessage(msg){window.states.push(msg);}
      };}}};
    });
    await page.addScriptTag({path:path.join(__dirname,'../extension/observe.js')});
    const wait = state => page.waitForFunction(s=>window.states.at(-1)?.state===s,state,{timeout:5000});
    const control = name => page.evaluate(n=>document.querySelector('button').dataset.testid=n,name);
    await page.locator('button').click(); await wait('thinking');
    await page.evaluate(()=>{
      history.pushState({},'', '/c/example');
      const article = document.createElement('article');
      article.dataset.turn='assistant';
      document.querySelector('main').append(article);
    });
    await control('stop-button'); await wait('working');
    await control('send-button'); await wait('done');
    await control('stop-button'); await wait('thinking');
    await page.locator('button').click(); await control('send-button'); await wait('idle');
    await page.locator('button').click(); await wait('thinking');
    await page.evaluate(()=>{
      const e = document.createElement('div');
      e.style.height='20px'; e.dataset.testid='conversation-turn-error';
      document.querySelector('main').append(e);
    });
    await wait('error');
    assert(await page.evaluate(()=>states.every(x=>Object.keys(x).length===1)));
    assert.deepEqual(errors,[]);
    console.log('PASS · Chrome fixture / first conversation / generation / completion / cancellation / error');
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
