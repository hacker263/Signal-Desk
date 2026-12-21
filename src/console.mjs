// Compact, plain text status for the normal Windows terminal and redirected diagnostics.
const printable = v => String(v??'').replace(/[\u0000-\u001f\u007f-\u009f]+/g,' ').trim();
function time(at) {
  return at?.match(/^\d{4}-\d\d-\d\dT(\d\d:\d\d:\d\d)/)?.[1]??'--:--:--';
}
export function statusText(data, columns=80) {
  const width=Math.max(30, Math.min(100, (Number(columns)||80)-2)), lines=[];
  function add(text) {
    let remaining=printable(text);
    while (remaining.length>width-2) {
      const limit=width-2, pos=remaining.lastIndexOf(' ',limit);
      const count=pos<1?limit:pos;
      lines.push('  '+remaining.slice(0,count).trimEnd());
      remaining=remaining.slice(count).trimStart();
    }
    if(remaining)lines.push('  '+remaining);
  }
  const header='FLIGHT DECK    '+time(data.now)+' UTC', coverage=data.coverage+' / 2 histories covered';
  if(width<60){add(header);add(coverage);}else add(header+'    '+coverage);
  lines.push('');
  const row=items=>items.map((s,i)=>printable(s).padEnd([6,8,15,11,14,7][i])).join('');
  if(width>=64)add(row(['ACCT','LOG','STATE','RELEASED','VERIFIED UTC','READS/S']));
  const issues=new Map();
  for(const a of data.accounts) {
    const cols=[a.account,a.source||'-',a.status,a.released?'yes':'no',time(a.lastVerifiedAt),a.rate];
    if(width>=64)add(row(cols));
    else {
      add('Account '+a.account+'  /  '+(a.source||'No log')+'  /  '+a.status);
      add('Released '+cols[3]+'   Last '+cols[4]+' UTC');
      add(a.rate+' reads/s');
    }
    if(['login','blocked','stalled','error','disconnected','unmatched','duplicate'].includes(a.status)&&a.reason) {
      if(!issues.has(a.reason))issues.set(a.reason,[]);
      issues.get(a.reason).push(a.account);
    }
  }
  lines.push('');
  add(data.counts.rounds+' verified   '+data.counts.gaps+' gaps   '+data.health.freeGB+' GB free   '+data.health.memoryMB+' MiB recorder');
  for(const [reason,ids] of issues)add((ids.length>1?'Accounts ':'Account ')+ids.join(', ')+'  /  '+reason);
  const last=data.health.lastError;
  if(last&&![...issues.keys()].some(s=>last.endsWith(s)))add('Last alert  /  '+last);
  return lines.join('\n');
}
