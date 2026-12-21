// Operates only a fresh test browser and the labelled local test fixture.
// Never connect this helper to a live instance. Screenshots contain synthetic data only.
import {chromium} from 'playwright-core';
import {join} from 'node:path';
import {existsSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {DeckServer} from '../src/server.mjs';
import {makeReplay} from '../fixtures/traffic.mjs';
import {findBrowser} from '../src/browser.mjs';
import {startDOMCheck} from './dom-check.mjs';
const fixture=makeReplay(), calls=[];
const runtime={engine:fixture.engine,store:fixture.store,view:()=>({...fixture.engine.view(),mode:'fixture'}),
  control:async(action,account)=>{
    calls.push({action,account});fixture.engine.control(action,account);
    fixture.engine.take();if(action==='pause')fixture.engine.released(account,true);
    return 'Local fixture updated';
  }};
const server=new DeckServer({runtime}),dom=await startDOMCheck();
const url=await server.listen(0);
const folder=mkdtempSync(join(tmpdir(),'Flight-UI-'));
const out='.validation';
let context;
try{
  let installed;
  try{installed=findBrowser();}catch{}
  const cached=join(process.env.USERPROFILE??'','AppData','Local','ms-playwright');
  const candidates=[installed,chromium.executablePath(),join(cached,'chromium-1255','chrome-win64','chrome.exe'),
    join(cached,'chromium_headless_shell-1255','chrome-headless-shell-win64','chrome-headless-shell.exe'),
    join(process.env['ProgramFiles(x86)']??'','Microsoft','Edge','Application','msedge.exe')].filter((exe,i,all)=>exe&&existsSync(exe)&&all.indexOf(exe)===i);
  for(const [index,executablePath] of candidates.entries()){
    const profile=join(folder,String(index));
    try {
      context=await chromium.launchPersistentContext(profile,{headless:true,chromiumSandbox:true,ignoreDefaultArgs:true,
        executablePath,acceptDownloads:false,timeout:12000,
        args:['--user-data-dir='+profile,'--remote-debugging-pipe','--headless=new','--no-first-run','--no-default-browser-check','about:blank']});
      break;
    } catch(e) {
      console.log('Local test browser '+(index+1)+' unavailable. '+(e.message.includes('0x6D')?'Crashpad pipe closed.':'Could not establish a browser session.'));
    }
  }
  if(!context)throw Error('No sandboxed Chromium launched. Screenshot and interaction tests remain unverified.');
  mkdirSync(out,{recursive:true});
  const page=context.pages()[0]||await context.newPage();
  page.setDefaultTimeout(7000);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.name));
  await page.goto(dom.url);
  await page.getByText('30 / 30 rendered checks passed',{exact:true}).waitFor();
  await page.goto(url);
  await page.getByLabel('Recorder access code').fill(server.issue());
  await page.getByRole('button',{name:'Connect',exact:true}).click();
  await page.getByText('Both histories covered',{exact:true}).waitFor();
  for(const [width,height] of [[1440,940],[390,844],[340,720]]){
    await page.setViewportSize({width,height});
    await page.getByRole('link',{name:'Overview',exact:true}).click();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.screenshot({path:join(out,'overview-'+width+'.png'),fullPage:true});
    await page.getByRole('button',{name:'Inspect evidence'}).click();
    await page.getByRole('dialog').waitFor();
    await page.screenshot({path:join(out,'inspector-'+width+'.png')});
    await page.keyboard.press('Escape');
    await page.getByRole('link',{name:'Flight log',exact:true}).click();
    await page.getByRole('button',{name:'Rounds',exact:true}).click();
    assert.equal(await page.getByRole('button',{name:'Rounds',exact:true}).getAttribute('aria-pressed'),'true');
    await page.getByLabel('Round chronology',{exact:true}).locator('.moment.round').first().waitFor();
    await page.getByRole('button',{name:'Recorder Activity',exact:true}).click();
    await page.getByRole('button',{name:'Gaps',exact:true}).click();
    await page.locator('.moment.gap').first().click();
    await page.getByText('Missed rounds',{exact:true}).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'Rounds',exact:true}).click();
    await page.getByRole('button',{name:'Recorder Activity',exact:true}).click();
    assert.equal(await page.getByRole('button',{name:'Gaps',exact:true}).getAttribute('aria-pressed'),'true');
    await page.getByRole('link',{name:'Exports',exact:true}).click();
    await page.getByText('Flight Deck exports',{exact:true}).waitFor();
    assert.equal(await page.locator('a[download]').count(),3);
    await page.getByRole('link',{name:'Health',exact:true}).click();
    await page.getByText('Account sessions',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  }
  await page.getByRole('link',{name:'Overview',exact:true}).click();
  await page.locator('[data-action=pause][data-account="1"]').first().click();
  await page.getByRole('button',{name:'Pause and release'}).click();
  await page.getByText('Account 1 released',{exact:true}).waitFor();
  assert.deepEqual(calls,[{action:'pause',account:'1'}]);
  assert.deepEqual(errors,[]);
  console.log('PASS. 30 rendered checks, dashboard login, three viewport widths, inspector, gaps, exports, health, manual release. See .validation.');
}catch(e){
  console.error(context?'Fixture QA did not pass. '+e.name+' at '+e.stack?.match(/ui-check.mjs:\d+/)?.[0]:e.message);
  process.exitCode=2;
}finally{
  await context?.close().catch(()=>{});await server.close();dom.close();fixture.close();
  rmSync(folder,{recursive:true,force:true,maxRetries:3});
}
