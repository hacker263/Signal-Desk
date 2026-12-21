// A lane's rendered game sample and native-window target check never overlap.
// Both still perform their original browser/window checks; the queue only
// controls when those checks happen.
export function serialInspection(){
  let tail=Promise.resolve();
  return work=>{
    const next=tail.then(work);
    tail=next.catch(()=>{});
    return next;
  };
}
