import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {inspectRendered} from '../src/browser-dom.mjs';
function node(innerText,extra={}){
  return {
    innerText,isConnected:true,closest:()=>null,contains:el=>el===this,
    checkVisibility:()=>true,querySelector:()=>null,querySelectorAll:()=>[],
    getBoundingClientRect:()=>({width:80,height:20,left:10,top:20,right:90,bottom:40}),
    ...extra
  };
}
function observer(input, {text='',tag='',action='Deposit',card=false,headers=[],close='Close',origin='https://www.betway.co.za',inputs=[]}={}){
  const button=node(close,{title:'',getAttribute:()=>null,hasAttribute:()=>false,matches:()=>true,contains:()=>true,
    click(){throw Error('An unrecognized close button was activated');}});
  const head=node('',{querySelectorAll:()=>[button]});
    const proof=node('',{querySelector:s=>s==='input'?(inputs[0]||null):null,querySelectorAll:s=>s==='input'?inputs:s.includes('modal-header')?[head]:[node('Server Seed:'),node('Combined SHA512 Hash:')]});
  const nodes=headers.map(textContent=>({textContent,parentElement:node(textContent)}));
  const document={
    body:{innerText:text},elementFromPoint:()=>button,
    querySelectorAll:s=>s==='app-fairness'&&card?[proof]:s==='button,[role="button"],a'?[node(action)]:tag&&s.includes(tag)?[node('')]:[],
    createTreeWalker:()=>({nextNode:()=>nodes.shift()})
  };
  return JSON.parse(JSON.stringify(runInNewContext('('+inspectRendered.toString()+')(input)',{
    document,input,innerWidth:1024,innerHeight:680,devicePixelRatio:1,NodeFilter:{SHOW_TEXT:4},
    location:new URL(origin), getComputedStyle:()=>({visibility:'visible',display:'block',opacity:1})
  })));
}

const good={matches:s=>s==='.modal-body > .content-wrapper > .content > .content-part > .value > input.value-input[readonly][type="text"]',get value(){throw Error('seed read')}};
const run=inputs=>observer({scope:'game',command:'inspect'},{card:true,headers:['Round #1234 5.15x'],inputs});
test('proof fields pass without reading values',()=>{assert.notEqual(run([good,good]).reason,'Unexpected completed-round layout');});
test('unexpected proof inputs block',()=>{for(const inputs of [[good],[good,good,good],[good,{matches:()=>false}]]) assert.equal(run(inputs).reason,'Unexpected completed-round layout');});
const client={matches:s=>s==='.modal-body > .content-wrapper > .content > .content-part.client > div > .value > .seed > input.value-input[readonly][type="text"]',get value(){throw Error('client seed value was read');}};
test('readonly client fields pass',()=>assert.notEqual(run([good,client,client,client,good]).reason,'Unexpected completed-round layout'));
test('extra or unexpected client fields block',()=>{for(const inputs of [[good,client,client,client,client,good],[good,client,{matches:()=>false},good]]) assert.equal(run(inputs).reason,'Unexpected completed-round layout');});
