// Rebuild a standalone, offline reader and the two synthetic hourly archives.
// Only the deterministic fixture generator can supply this export.
import {dayExportFiles,zipFiles} from '../src/round-export.mjs';
import {makeReplay} from '../fixtures/traffic.mjs';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const folder=fileURLToPath(new URL('../samples/',import.meta.url));
const asset=name=>readFileSync(new URL('../public/'+name,import.meta.url),'utf8');
function build() {
  const fixture=makeReplay();
  try {
    const state=fixture.view();
    mkdirSync(folder,{recursive:true});
    const archives={},previews={};
    for(const {hour} of state.hours){
      for(const ext of ['json','csv']){
        const name=hour+'.'+ext, text=readFileSync(join(fixture.store.exportDir,name),'utf8');
        writeFileSync(join(folder,'SAMPLE-'+name),text);

      }
    }
    const literal=v=>JSON.stringify(v).replaceAll('<','\\u003c');
    for(const day of state.archiveDays){
      const records=fixture.store.recordsForDay(day);
      previews['archive/'+day+'/preview']=fixture.store.archiveDayPreview(day);
      for(const kind of ['rounds','details','diagnostics']){
        const zip=zipFiles(dayExportFiles(day,kind,records));
        archives['archive/'+day+'/'+kind+'.zip']={name:'SAMPLE-FlightDeck-'+kind+'-'+day+'-SAST.zip',bytes:[...zip]};
      }
    }
    const data='const fixtureSnapshot='+literal(state)+',previews='+literal(previews)+',archives='+literal(archives)+';\n'+
      'for(const file of Object.values(archives))file.url=URL.createObjectURL(new Blob([new Uint8Array(file.bytes)],{type:"application/zip"}));\n';
    let js=asset('deck.js').replace('const preview = new URLSearchParams(location.search).get(\'replay\') === \'1\';','const preview = false;');
    const start=js.indexOf('async function request('), end=js.indexOf('async function refresh(');
    if(start<0||end<0)throw Error('Check replay integration');
    js=js.slice(0,start)+'async function request(path){if(path==="state")return fixtureSnapshot;if(previews[path])return previews[path];throw Error("Read-only playback");}\n'+js.slice(end);
    const x=js.indexOf('function archiveDownload('),y=js.indexOf('function sessionReceiptCard(',x);
    if(x<0||y<0)throw Error('No archive template');
    js=js.slice(0,x)+`function archiveDownload(path){
      const f=archives[path];return f?'="'+f.name+'" href="'+f.url+'"':' aria-disabled="true"';
    }
    `+js.slice(y);
    const fonts=asset('deck-flight.css').replace(/\/fonts\/([\w-]+\.woff)/g,(_,name)=>
      'data:font/woff;base64,'+readFileSync(new URL('../public/fonts/'+name,import.meta.url)).toString('base64'));
    const licenses=['inter','space-grotesk'].map(name=>asset('fonts/OFL-'+name+'.txt')).join('\n');
    js=js.replaceAll('/airframe.svg#','#')
      .replace('Older archives remain in the local exports folder.','The downloads contain the complete simulated session.')
      .replace('Recorder offline. Check that the PC is awake and connected.','Reopen this local file in a current browser.');
    const airframe=asset('airframe.svg').replace('<svg ','<svg aria-hidden="true" width="0" height="0" style="position:absolute" ');
    const mark='data:image/svg+xml;base64,'+Buffer.from(asset('mark.svg')).toString('base64');
    const html=asset('index.html').replaceAll('/mark.svg',mark)
      .replace(/<title>[^<]+<\/title>/,'<title>Flight Deck | Offline replay</title>')
      .replace('<meta charset="utf-8">','<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data:; font-src data:; connect-src \'none\'; form-action \'none\'; base-uri \'none\'">')
      .replace('<link rel="stylesheet" href="/deck.css">',()=>'<style>'+asset('deck.css')+'</style>')
      .replace('<link rel="stylesheet" href="/deck-settings.css">',()=>'<style>'+asset('deck-settings.css')+'</style>')
      .replace('<link rel="stylesheet" href="/deck-flight.css">',()=>'<style>/* '+licenses+' */\n'+fonts+'</style>')
      .replace('<script type="module" src="/deck.js"></script>','')
      .replace('<body>',()=>'<body>\n'+airframe)
      .replace('Connecting to the recorder.','Loading simulated evidence.')
      .replace('</body>',()=>'<script>\n'+data+js+'\n</script>\n</body>');
    if(/fetch\(|<script[^>]+src=|\/api\/|<iframe/i.test(html))throw Error('Unexpected dependency');
    writeFileSync(join(folder,'Flight-Deck-Replay.html'),html);
    console.log('Saved '+state.frames.length+' fixture moments and '+state.hours.length+' hourly JSON and CSV pairs.');
  } finally {fixture.close();}
}
build();
