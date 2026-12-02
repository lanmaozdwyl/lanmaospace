import {listCards} from '../lib/review-cards.mjs?v=20261202d';
export function attachCardManager(uid, notify, changed) {
    const el=id=>document.getElementById(id);
    const box=el('card-manager'), list=el('card-list'), form=el('card-edit');
    const undo=el('card-undo-wrap');
    let live=true, original=null, undoRow=null;
    function remember(key,before,after){
        undoRow={key,before,after};undo.hidden=false;
    }
    function choose(){
        const key=list.value;
        original=key && localStorage.getItem(key);
        form.hidden=!original;
        const c=original?JSON.parse(original):{};
        el('card-question').value=c.question||'';
        el('card-date').value=c.due||'';
        el('card-archive').textContent=c.archived?'恢复到待复习':'归档';
    }
    function render(reset=false){
        if(!live||!box.open)return;
        try{
            const old=list.value, search=el('card-search').value.trim().toLowerCase();
            const rows=listCards(localStorage,uid).filter(({card:c})=>
                Boolean(c.archived)===el('card-archived').checked &&
                [c.question,c.bookTitle,c.book].join(' ').toLowerCase().includes(search));
            list.replaceChildren(...rows.map(({key,card:c})=>new Option(c.question,key)));
            if(rows.some(r=>r.key===old))list.value=old;
            if(reset || old!==list.value || !old || !original)choose();
            el('card-count').textContent=rows.length+' 张卡';
        }catch{notify('无法读取卡片，请重试。');}
    }
    async function write(key,expected,next,undoing){
        try{
            const work=()=>{
                if(!live)return;
                if(localStorage.getItem(key)!==expected){notify('卡片已在另一页更新，请重新选择后修改。');render(true);return;}
                localStorage.setItem(key,next);
                if(undoing){undoRow=null;undo.hidden=true;}else remember(key,expected,next);
                render(true);changed();notify(undoing?'已撤销。':'已保存卡片。');
            };
            if(navigator.locks)await navigator.locks.request(key,work);else work();
        }catch{notify('保存失败，请检查本机存储。');}
    }
    form.onsubmit=e=>{
        e.preventDefault();
        const q=el('card-question').value.trim();
        if(!original || !q)return;
        write(list.value,original,JSON.stringify({...JSON.parse(original),question:q,due:el('card-date').value}),false);
    };
    el('card-archive').onclick=()=>{if(original){const c=JSON.parse(original);write(list.value,original,JSON.stringify({...c,archived:!c.archived}),false);}};
    el('card-undo').onclick=()=>{if(undoRow)write(undoRow.key,undoRow.after,undoRow.before,true);};
    list.onchange=choose;box.ontoggle=()=>render(true);
    el('card-search').oninput=()=>render();el('card-archived').onchange=()=>render(true);
    box.hidden=false;
    return {remember,render,clear(){
        live=false;original=undoRow=null;undo.hidden=box.hidden=true;box.open=false;list.replaceChildren();
        form.reset();form.hidden=true;el('card-search').value='';el('card-count').textContent='';
    }};
}
