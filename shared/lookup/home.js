// 首页只绑定页眉和选区。保留原输入节点，脚本到达前的输入也交给共享查词页。
const bar=document.querySelector(".daily-bar");
const base=new URL("./",document.baseURI);
const ui=bar.lookupToolbar=lookupToolbar(bar,base,matchMedia("(pointer:coarse)").matches);
const events=new AbortController(), options={signal:events.signal};
const entry=document.currentScript.dataset.src;
let loading;
function request() {
    return loading??=new Promise(resolve=>{
        ui.form.setAttribute("aria-busy","true");
        const script=document.createElement("script");
        script.src=entry;
        script.onload=()=>resolve(true);
        script.onerror=()=>{
            script.remove();
            loading=null;
            ui.field.setCustomValidity("查词资源读取失败，请重试。");
            ui.field.reportValidity();
            ui.field.setCustomValidity("");
            resolve(false);
        };
        document.head.append(script);
    }).finally(()=>ui.form.removeAttribute("aria-busy"));
}
function enter() {
    ui.enter=true;
    request();
}
function restore() {
    if (history.state?.dailyLookupPage || history.state?.dailyRandomLookup ||
        new URLSearchParams(location.hash.slice(1)).has("lookup")) request();
}
ui.disconnect=()=>events.abort();
ui.selectionQuery=bindLookupSelection({node,base,load:request});
ui.field.addEventListener("focus",enter,options);
ui.field.addEventListener("input",enter,options);
ui.form.addEventListener("submit",event=>{event.preventDefault(); enter();},options);
ui.form.addEventListener("pointerenter",request,options);
ui.gear.addEventListener("click",()=>{ui.settings=true; request();},options);
window.addEventListener("popstate",restore,options);
restore();
