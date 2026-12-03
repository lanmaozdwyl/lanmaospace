import {listCards,practiceFor} from '../lib/review-cards.mjs?v=20261203a';
export function attachCardManager(uid, notify, changed) {
    const el=id=>document.getElementById(id);
    const box=el('card-manager'), list=el('card-list'), form=el('card-edit');
    const undo=el('card-undo-wrap');
    let live=true, original=null, undoRow=null;
    const drafts=new Map();
    const question=el('card-question'), date=el('card-date'), status=el('card-draft-status');
    const discard=el('card-discard');
    let selected='';
    const history=el('card-history');
    function showHistory(card){
        const rows=Array.isArray(card?.history)?card.history:card?.response?[{answer:card.response}]:[];
        history.hidden=!card;
        const items=rows.slice(-5).reverse().map(row=>{
            const item=document.createElement('li');
            const title=document.createElement('strong');
            title.textContent=row.at ? new Date(row.at).toLocaleString('zh-CN')+' · '+practiceFor(row).label+' · '+(row.good?'记住了':'还模糊') : '较早的回答（日期未记录）';
            item.append(title);
            for(const line of [row.question,row.answer || '这次没有写答案',row.reason==='apply'?'卡点：不会用':row.reason==='recall'?'卡点：想不起来':'']){
                if(line){const p=document.createElement('p');p.textContent=line;item.append(p);}
            }
            return item;
        });
        if(card && !items.length){const empty=document.createElement('li');empty.textContent='完成第一次复习后，回答会出现在这里。';items.push(empty);}
        history.querySelector('ol').replaceChildren(...items);
    }
    function draftFor(key){
        if(drafts.has(key))return drafts.get(key);
        try{return JSON.parse(sessionStorage.getItem('edit:'+key));}catch{return null;}
    }
    function setDraft(key,data){
        if(!key)return;
        if(data)drafts.set(key,data);else drafts.delete(key);
        try{if(data)sessionStorage.setItem('edit:'+key,JSON.stringify(data));else sessionStorage.removeItem('edit:'+key);}catch{}
    }
    function track(){
        if(!live || !original || !selected)return;
        const saved=JSON.parse(original);
        const dirty=question.value!==saved.question || date.value!==saved.due;
        setDraft(selected,dirty?{original,question:question.value,due:date.value}:null);
        status.textContent=dirty?'有未保存修改。切换卡片后回来可继续编辑。':'';
        discard.hidden=!dirty;
    }
    question.oninput=date.oninput=track;
    discard.onclick=()=>{setDraft(selected,null);choose();question.focus();};
    function remember(key,before,after){
        undoRow={key,before,after};undo.hidden=false;
    }
    function choose(){
        const key=list.value;
        if(selected!==key)history.open=false;
        selected=key;
        const latest=key && localStorage.getItem(key);
        const draft=key && draftFor(key);
        showHistory(latest ? JSON.parse(latest) : null);
        original=latest && (draft?.original || latest);
        form.hidden=!original;
        const c=original?JSON.parse(original):{};
        question.value=draft?.question ?? c.question ?? '';
        date.value=draft?.due ?? c.due ?? '';
        discard.hidden=!draft;
        status.textContent=draft?(latest!==original?'另一页更新了此卡，你的草稿仍在。':'已找回本页未保存的修改。'):'';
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
            if(reset || old!==list.value || !old || !original || localStorage.getItem(list.value)!==original)choose();
            el('card-count').textContent=rows.length+' 张卡';
        }catch{notify('无法读取卡片，请重试。');}
    }
    async function write(key,expected,next,undoing){
        try{
            const work=()=>{
                if(!live)return;
                const latest=localStorage.getItem(key);
                if(latest!==expected){
                    if(!undoing && latest && next && key===selected){
                        const base=JSON.parse(expected), local=JSON.parse(next), remote=JSON.parse(latest);
                        const fields=['question','due','archived'].filter(name=>local[name]!==base[name]);
                        if(fields.some(name=>remote[name]!==base[name] && remote[name]!==local[name])){
                            notify('同一项已在另一页修改。本页草稿仍在，请核对后再保存。');
                            setDraft(key,{original:latest,question:local.question===base.question ? remote.question : question.value,
                                due:local.due===base.due ? remote.due : date.value});
                            render(true);
                            status.textContent='另一页的问题：'+remote.question+'（'+remote.due+'）。再次保存将采用当前输入。';
                            return;
                        }
                        for(const name of fields)remote[name]=local[name];
                        next=JSON.stringify(remote);expected=latest;
                    }else{notify('卡片已在另一页更新，未覆盖该版本。');render(true);return;}
                }
                localStorage.setItem(key,next);
                if(!undoing && JSON.parse(next).archived===JSON.parse(expected).archived)setDraft(key,null);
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
        history.open=false;showHistory(null);live=false;drafts.clear();selected='';status.textContent='';discard.hidden=true;original=undoRow=null;undo.hidden=box.hidden=true;box.open=false;list.replaceChildren();
        form.reset();form.hidden=true;el('card-search').value='';el('card-count').textContent='';
    }};
}
